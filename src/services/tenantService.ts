import fs from 'fs';
import path from 'path';
import os from 'os';
import { FirebaseService } from './firebaseService.js';

/**
 * Interfaz que define el modelo de documento de la colección 'empresas' en Firestore.
 * Representa la configuración fiscal y credenciales SIFEN de un cliente/inquilino (Tenant SaaS).
 */
export interface EmpresaTenant {
  ruc: string;
  razonSocial: string;
  csc: string;
  idCsc: string;
  rutaCertificadoStorage: string;
  claveCertificado: string;
  ambiente?: 'test' | 'prod';
  timbradoNumero?: string;
  timbradoFecha?: string;
  establecimiento?: string;
  puntoExpedicion?: string;
  direccion?: string;
  telefono?: string;
  correo?: string;
  nombreFantasia?: string;
  actividadesEconomicas?: Array<{ codigo: string; descripcion: string }>;
  activo?: boolean;
  creadoEn?: string;
  actualizadoEn?: string;
  tipoContribuyente?: 1 | 2; // 1 = Persona Física, 2 = Persona Jurídica
  tipoTransaccion?: number;  // 1 = Mercadería, 2 = Prestación de servicios
  numeroCasa?: string;
  departamento?: number;
  departamentoDescripcion?: string;
  distrito?: number;
  distritoDescripcion?: string;
  ciudad?: number;
  ciudadDescripcion?: string;
}

/**
 * Resultado completo de la resolución de un inquilino
 */
export interface TenantConfig {
  empresa: EmpresaTenant;
  certificadoBuffer: Buffer;
  rutaLocalCertificado: string;
  tamanioBytes: number;
}

/**
 * Cache en memoria de certificados descargados para optimizar el rendimiento multi-inquilino.
 */
interface CacheEntry {
  config: TenantConfig;
  expiraEn: number;
}

const cacheTenants = new Map<string, CacheEntry>();
const CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutos de cache

export class TenantService {
  /**
   * Colección en Firestore donde residen los datos de los inquilinos
   */
  private static readonly COLECCION_EMPRESAS = 'empresas';

  /**
   * Normaliza un RUC quitando espacios en blanco para búsquedas consistentes
   */
  private static normalizarRuc(ruc: string): string {
    return (ruc || '').trim();
  }

  /**
   * Consulta Firestore para obtener la información de la empresa por su RUC
   * @param ruc RUC de la empresa (inquilino)
   */
  public static async consultarEmpresaPorRuc(ruc: string): Promise<EmpresaTenant> {
    const rucNormalizado = this.normalizarRuc(ruc);
    if (!rucNormalizado) {
      throw new Error('Debe proporcionar un RUC válido para consultar la empresa.');
    }

    const firestore = FirebaseService.db;
    const coleccion = firestore.collection(this.COLECCION_EMPRESAS);

    // 1. Intentar buscar por ID de documento (clave primaria: RUC)
    const docSnapshot = await coleccion.doc(rucNormalizado).get();
    if (docSnapshot.exists) {
      const data = docSnapshot.data() as EmpresaTenant;
      return { ...data, ruc: data.ruc || rucNormalizado };
    }

    // 2. Intentar buscar por el campo 'ruc'
    const querySnapshot = await coleccion.where('ruc', '==', rucNormalizado).limit(1).get();
    if (!querySnapshot.empty) {
      const doc = querySnapshot.docs[0];
      const data = doc.data() as EmpresaTenant;
      return { ...data, ruc: data.ruc || rucNormalizado };
    }

    // 3. Fallback: buscar sin dígito verificador si vino con guion
    if (rucNormalizado.includes('-')) {
      const rucSinDv = rucNormalizado.split('-')[0].trim();
      const querySinDv = await coleccion.where('ruc', '==', rucSinDv).limit(1).get();
      if (!querySinDv.empty) {
        const doc = querySinDv.docs[0];
        const data = doc.data() as EmpresaTenant;
        return { ...data, ruc: data.ruc || rucNormalizado };
      }
    }

    throw new Error(`Empresa no encontrada en Firestore para el RUC: "${rucNormalizado}". Verifique la colección "${this.COLECCION_EMPRESAS}".`);
  }

  /**
   * Descarga el archivo del certificado digital (.p12) desde Cloud Storage a un Buffer en memoria
   * @param rutaStorage Ruta del objeto en el bucket (ej. 'certificados/80012345-6/certificado.p12' o URL gs://)
   */
  public static async descargarCertificadoStorage(rutaStorage: string): Promise<Buffer> {
    if (!rutaStorage || rutaStorage.trim() === '') {
      throw new Error('La empresa no tiene configurada la ruta del certificado en Cloud Storage (rutaCertificadoStorage vacía).');
    }

    let bucket = FirebaseService.bucket;
    let rutaObjeto = rutaStorage.trim();

    // Soporte para rutas con prefijo gs://bucket-name/ruta/archivo.p12
    if (rutaObjeto.startsWith('gs://')) {
      const sinPrefijo = rutaObjeto.replace('gs://', '');
      const partes = sinPrefijo.split('/');
      const bucketName = partes[0];
      rutaObjeto = partes.slice(1).join('/');
      bucket = FirebaseService.storage.bucket(bucketName);
    }

    console.log(`📥 [Cloud Storage] Descargando certificado: gs://${bucket.name}/${rutaObjeto}...`);

    const file = bucket.file(rutaObjeto);
    const [existe] = await file.exists();

    if (!existe) {
      throw new Error(`El archivo de certificado no existe en Cloud Storage: gs://${bucket.name}/${rutaObjeto}`);
    }

    const [archivoBuffer] = await file.download();
    console.log(`✅ [Cloud Storage] Certificado descargado con éxito (${archivoBuffer.length} bytes).`);

    return archivoBuffer;
  }

  /**
   * Obtiene la configuración completa del inquilino: datos en Firestore y certificado .p12
   * descargado dinámicamente desde Cloud Storage hacia la memoria y el directorio temporal /tmp/.
   * 
   * @param ruc RUC de la empresa inquilina
   * @param forzarDescarga Si es true, ignora el cache en memoria y descarga de nuevo
   */
  public static async obtenerTenantPorRuc(ruc: string, forzarDescarga = false): Promise<TenantConfig> {
    const rucNormalizado = this.normalizarRuc(ruc);

    // Verificar cache en memoria si no se fuerza la recarga
    if (!forzarDescarga) {
      const cacheado = cacheTenants.get(rucNormalizado);
      if (cacheado && cacheado.expiraEn > Date.now()) {
        if (fs.existsSync(cacheado.config.rutaLocalCertificado)) {
          return cacheado.config;
        }
      }
    }

    // 1. Consultar documento en Firestore
    const empresa = await this.consultarEmpresaPorRuc(rucNormalizado);

    // 2. Descargar certificado desde Cloud Storage a Buffer
    const certificadoBuffer = await this.descargarCertificadoStorage(empresa.rutaCertificadoStorage);

    // 3. Persistir dinámicamente hacia /tmp/cert_{ruc}.p12
    const sanitizedRuc = rucNormalizado.replace(/[^a-zA-Z0-9-]/g, '_');
    const tempDir = (process.platform === 'win32' && !fs.existsSync('/tmp')) ? os.tmpdir() : '/tmp';
    if (!fs.existsSync(tempDir)) {
      try {
        fs.mkdirSync(tempDir, { recursive: true });
      } catch (_) {}
    }
    const rutaLocalCertificado = path.join(tempDir, `cert_${sanitizedRuc}.p12`);

    fs.writeFileSync(rutaLocalCertificado, certificadoBuffer);
    console.log(`💾 [Tenant SaaS] Certificado guardado en: ${rutaLocalCertificado}`);

    const config: TenantConfig = {
      empresa,
      certificadoBuffer,
      rutaLocalCertificado,
      tamanioBytes: certificadoBuffer.length
    };

    // Guardar en cache
    cacheTenants.set(rucNormalizado, {
      config,
      expiraEn: Date.now() + CACHE_TTL_MS
    });

    return config;
  }

  /**
   * Registra un nuevo inquilino en la plataforma SaaS:
   * 1. Sube el archivo .p12 recibido en memoria a Cloud Storage en la ruta `certificados/{ruc}.p12`.
   * 2. Registra todos los datos del inquilino en la colección 'empresas' de Firestore.
   * 3. Invalida y refresca el cache local en memoria.
   * 
   * @param datos Objeto con los datos de la empresa (ruc, razonSocial, csc, idCsc, claveCertificado, etc.)
   * @param archivoP12Buffer Buffer del archivo .p12 subido en memoria
   */
  public static async registrarNuevoTenant(
    datos: {
      ruc: string;
      razonSocial: string;
      csc: string;
      idCsc: string;
      claveCertificado: string;
      ambiente?: 'test' | 'prod';
      nombreFantasia?: string;
      timbradoNumero?: string;
      timbradoFecha?: string;
      establecimiento?: string;
      puntoExpedicion?: string;
      direccion?: string;
      telefono?: string;
      correo?: string;
      actividadesEconomicas?: Array<{ codigo: string; descripcion: string }>;
    },
    archivoP12Buffer: Buffer
  ): Promise<EmpresaTenant> {
    const rucNormalizado = this.normalizarRuc(datos.ruc);
    if (!rucNormalizado) {
      throw new Error('El RUC de la empresa es obligatorio.');
    }
    if (!datos.razonSocial?.trim()) {
      throw new Error('La razón social de la empresa es obligatoria.');
    }
    if (!datos.csc?.trim()) {
      throw new Error('El código de seguridad del contribuyente (CSC) es obligatorio.');
    }
    if (!datos.idCsc?.trim()) {
      throw new Error('El identificador de CSC (idCsc) es obligatorio.');
    }
    if (!datos.claveCertificado?.trim()) {
      throw new Error('La contraseña del certificado digital (claveCertificado) es obligatoria.');
    }
    if (!archivoP12Buffer || archivoP12Buffer.length === 0) {
      throw new Error('El archivo del certificado digital (.p12) es obligatorio.');
    }

    const bucket = FirebaseService.bucket;
    const rutaStorage = `certificados/${rucNormalizado}.p12`;

    console.log(`📤 [Cloud Storage] Subiendo certificado para ${rucNormalizado} a gs://${bucket.name}/${rutaStorage}...`);
    const file = bucket.file(rutaStorage);

    await file.save(archivoP12Buffer, {
      contentType: 'application/x-pkcs12',
      resumable: false,
      metadata: {
        ruc: rucNormalizado,
        subidoEn: new Date().toISOString()
      }
    });

    console.log(`✅ [Cloud Storage] Certificado subido exitosamente a ${rutaStorage}.`);

    // 2. Registrar datos en Firestore en la colección 'empresas'
    const firestore = FirebaseService.db;
    const coleccion = firestore.collection(this.COLECCION_EMPRESAS);

    // Preparar objeto base con valores por defecto para evitar 'undefined' en Firestore
    const tenantBase: Record<string, any> = {
      ruc: rucNormalizado,
      razonSocial: datos.razonSocial.trim(),
      csc: datos.csc.trim(),
      idCsc: datos.idCsc.trim(),
      rutaCertificadoStorage: rutaStorage,
      claveCertificado: datos.claveCertificado.trim(),
      ambiente: datos.ambiente || 'test',
      establecimiento: datos.establecimiento?.trim() || '001',
      puntoExpedicion: datos.puntoExpedicion?.trim() || '001',
      actividadesEconomicas: Array.isArray(datos.actividadesEconomicas) ? datos.actividadesEconomicas : [],
      activo: true,
      creadoEn: new Date().toISOString(),
      actualizadoEn: new Date().toISOString()
    };

    // Agregar campos opcionales únicamente si contienen un valor definido y no vacío
    if (datos.nombreFantasia && typeof datos.nombreFantasia === 'string' && datos.nombreFantasia.trim()) {
      tenantBase.nombreFantasia = datos.nombreFantasia.trim();
    }
    if (datos.timbradoNumero && typeof datos.timbradoNumero === 'string' && datos.timbradoNumero.trim()) {
      tenantBase.timbradoNumero = datos.timbradoNumero.trim();
    }
    if (datos.timbradoFecha && typeof datos.timbradoFecha === 'string' && datos.timbradoFecha.trim()) {
      tenantBase.timbradoFecha = datos.timbradoFecha.trim();
    }
    if (datos.direccion && typeof datos.direccion === 'string' && datos.direccion.trim()) {
      tenantBase.direccion = datos.direccion.trim();
    }
    if (datos.telefono && typeof datos.telefono === 'string' && datos.telefono.trim()) {
      tenantBase.telefono = datos.telefono.trim();
    }
    if (datos.correo && typeof datos.correo === 'string' && datos.correo.trim()) {
      tenantBase.correo = datos.correo.trim();
    }

    // Sanitizar explícitamente eliminando cualquier propiedad con valor undefined
    const tenantSanitizado = this.sanitizarParaFirestore(tenantBase);

    await coleccion.doc(rucNormalizado).set(tenantSanitizado, { merge: true });
    console.log(`✅ [Firestore] Empresa registrada exitosamente con ID ${rucNormalizado}.`);

    // 3. Invalidar cache previo para este RUC
    this.invalidarCache(rucNormalizado);

    return tenantSanitizado as EmpresaTenant;
  }

  /**
   * Sanitiza cualquier objeto o estructura antes de enviarla a Firestore,
   * eliminando de forma recursiva cualquier clave cuyo valor sea `undefined`
   * para prevenir el error 'Cannot use undefined as a Firestore value'.
   */
  public static sanitizarParaFirestore<T extends Record<string, any>>(obj: T): T {
    const sanitizado: Record<string, any> = {};
    for (const [key, value] of Object.entries(obj)) {
      if (value === undefined) {
        continue;
      }
      if (value !== null && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date)) {
        sanitizado[key] = this.sanitizarParaFirestore(value);
      } else {
        sanitizado[key] = value;
      }
    }
    return sanitizado as T;
  }

  /**
   * Limpia manualmente el cache de un inquilino (útil cuando actualiza su certificado en Storage)
   */
  public static invalidarCache(ruc: string): void {
    const rucNormalizado = this.normalizarRuc(ruc);
    const item = cacheTenants.get(rucNormalizado);
    if (item && fs.existsSync(item.config.rutaLocalCertificado)) {
      try {
        fs.unlinkSync(item.config.rutaLocalCertificado);
      } catch {}
    }
    cacheTenants.delete(rucNormalizado);
  }

/**
   * Obtiene e incrementa de forma atómica en Firestore el siguiente número correlativo de factura,
   * separado por empresa, ambiente (test/prod), timbrado, establecimiento y punto de expedición.
   */
  public static async obtenerSiguienteNumeroDocumento(params: {
    ruc: string;
    ambiente: 'test' | 'prod';
    timbradoNumero: string;
    establecimiento?: string;
    puntoExpedicion?: string;
    tipoDocumento?: string;
  }): Promise<{ numero: number; numeroFormateado: string; claveContador: string }> {
    const rucNormalizado = this.normalizarRuc(params.ruc);
    if (!rucNormalizado) {
      throw new Error('Debe proporcionar un RUC válido para obtener la numeración correlativa.');
    }

    const ambiente = params.ambiente === 'prod' ? 'prod' : 'test';
    const timbrado = String(params.timbradoNumero || '00000000').replace(/\D/g, '') || '00000000';
    const est = String(params.establecimiento || '001').padStart(3, '0');
    const pun = String(params.puntoExpedicion || '001').padStart(3, '0');
    const tipo = String(params.tipoDocumento || '1');

    const claveContador = `${ambiente}_${timbrado}_${est}_${pun}_tipo${tipo}`;
    const firestore = FirebaseService.db;
    const contadorRef = firestore
      .collection(this.COLECCION_EMPRESAS)
      .doc(rucNormalizado)
      .collection('contadores')
      .doc(claveContador);

    const siguienteNumero = await firestore.runTransaction(async (tx) => {
      const snap = await tx.get(contadorRef);
      const ultimo = snap.exists ? Number(snap.data()?.ultimoNumero || 0) : 0;
      const siguiente = ultimo + 1;

      tx.set(
        contadorRef,
        {
          ultimoNumero: siguiente,
          numeroFormateado: String(siguiente).padStart(7, '0'),
          ambiente,
          timbradoNumero: timbrado,
          establecimiento: est,
          puntoExpedicion: pun,
          tipoDocumento: tipo,
          actualizadoEn: new Date().toISOString()
        },
        { merge: true }
      );

      return siguiente;
    });

    const numeroFormateado = String(siguienteNumero).padStart(7, '0');
    console.log(`🔢 [Numeración Correlativa] ${rucNormalizado} (${claveContador}) -> ${est}-${pun}-${numeroFormateado}`);

    return {
      numero: siguienteNumero,
      numeroFormateado,
      claveContador
    };
  }  
public static async guardarFacturaEmitida(params: {
    ruc: string;
    cdc: string;
    ambiente: 'test' | 'prod';
    timbradoNumero: string;
    establecimiento: string;
    puntoExpedicion: string;
    numeroDocumento: string;
    estado: string;
    codigoRespuesta?: string;
    mensajeRespuesta?: string;
    dProtAut?: string;
    qrUrl?: string;
    totalGeneral?: number;
    receptor?: { ruc?: string; razonSocial?: string };
    fechaEmision?: string;
    fechaProcesamiento?: string;
  }): Promise<void> {
    const rucNormalizado = this.normalizarRuc(params.ruc);
    if (!rucNormalizado || !params.cdc) return;

    const ref = FirebaseService.db
      .collection(this.COLECCION_EMPRESAS)
      .doc(rucNormalizado)
      .collection('facturas')
      .doc(params.cdc);

    const payload = this.sanitizarParaFirestore({
      ...params,
      ruc: rucNormalizado,
      guardadoEn: new Date().toISOString()
    });

    await ref.set(payload, { merge: true });
  }
}
export default TenantService;
