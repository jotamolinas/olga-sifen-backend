export interface SifenParamsAndData {
  params: any;
  data: any;
}

function generarCodigoSeguridad9Digitos(): number {
  return Math.floor(100000000 + Math.random() * 900000000);
}

function calcularDvRucParaguay(rucBase: string): string {
  const clean = String(rucBase || '').replace(/\D/g, '');
  if (!clean) return '1';
  let total = 0;
  let k = 2;
  for (let i = clean.length - 1; i >= 0; i--) {
    total += Number(clean[i]) * k;
    k = k === 11 ? 2 : k + 1;
  }
  const resto = total % 11;
  const dv = resto > 1 ? 11 - resto : 0;
  return String(dv);
}

export function obtenerDatosPruebaSifenV150(inputBody: any = {}): SifenParamsAndData {
  const now = new Date();
 const toLocalIso = (d: Date) => {
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  };
  const fechaEnvioIso = toLocalIso(now);
  const fechaFacturaIso = toLocalIso(new Date(now.getTime() - 10 * 60 * 1000));
  const userParams = inputBody?.params || inputBody?.emisor || {};
  const rucRaw = String(userParams.ruc || inputBody?.ruc || '80012345-6').trim();
  const rucBase = rucRaw.split('-')[0].replace(/\D/g, '') || '80012345';
  const dvCalculado = String(userParams.dveruc || rucRaw.split('-')[1] || calcularDvRucParaguay(rucBase));

  const params = {
    version: 150,
    sincronico: 'S',
    tipoContribuyente: Number(userParams.tipoContribuyente || 2),
    tipoRegimen: Number(userParams.tipoRegimen || 8),
    ruc: `${rucBase}-${dvCalculado}`,
    rucSinDv: rucBase,
    dveruc: dvCalculado,
    razonSocial: String(userParams.razonSocial || 'Escribanía Notarial Dra. Olga Benítez - Registro Notarial N° 12'),
    nombreFantasia: String(userParams.nombreFantasia || userParams.razonSocial || 'Escribanía Notarial Olga Benítez'),
    actividadesEconomicas:
      Array.isArray(userParams.actividadesEconomicas) && userParams.actividadesEconomicas.length > 0
        ? userParams.actividadesEconomicas
        : [{ codigo: '69108', descripcion: 'Actividades notariales' }],
    timbradoNumero: String(userParams.timbradoNumero || '12567890'),
    timbradoFecha: String(userParams.timbradoFecha || '2026-01-01'),
    establecimientos:
      Array.isArray(userParams.establecimientos) && userParams.establecimientos.length > 0
        ? userParams.establecimientos
       : [
            {
              codigo: String(userParams.establecimiento || '001').padStart(3, '0'),
              direccion: String(userParams.direccion || 'Sin dirección'),
              numeroCasa: String(userParams.numeroCasa || '0'),
              complementoDireccion1: String(userParams.complementoDireccion1 || ''),
              complementoDireccion2: String(userParams.complementoDireccion2 || ''),
              departamento: Number(userParams.departamento || 1),
              departamentoDescripcion: String(userParams.departamentoDescripcion || 'CAPITAL'),
              distrito: Number(userParams.distrito || 1),
              distritoDescripcion: String(userParams.distritoDescripcion || 'ASUNCION (DISTRITO)'),
              ciudad: Number(userParams.ciudad || 1),
              ciudadDescripcion: String(userParams.ciudadDescripcion || 'ASUNCION (DISTRITO)'),
              telefono: String(userParams.telefono || '021000000'),
              email: String(userParams.correo || userParams.email || 'sin-correo@olga.com.py'),
              denominacion: String(userParams.denominacionSucursal || userParams.denominacion || 'Casa Matriz').trim().slice(0, 30)
            }
          ]
  };

  const userData = inputBody?.data || {};
  const userCliente = userData.cliente || inputBody?.cliente || {};
  const cliente = {
    contribuyente: Boolean(userCliente.contribuyente ?? false),
    tipoOperacion: Number(userCliente.tipoOperacion || 2),
    razonSocial: String(userCliente.razonSocial || 'JUAN CARLOS PEREZ'),
    documentoTipo: Number(userCliente.documentoTipo || 1),
    documentoNumero: String(userCliente.documentoNumero || userCliente.numeroDocumento || '1234567'),
    ruc: String(userCliente.ruc || '1234567-8'),
    direccion: String(userCliente.direccion || 'Av. Espana'),
    numeroCasa: String(userCliente.numeroCasa || '500'),
    departamento: Number(userCliente.departamento || 1),
    distrito: Number(userCliente.distrito || 1),
    ciudad: Number(userCliente.ciudad || 1),
    pais: String(userCliente.pais || 'PRY'),
    paisDescripcion: String(userCliente.paisDescripcion || 'Paraguay'),
    tipoDocumento: Number(userCliente.tipoDocumento || 1),
    numeroDocumento: String(userCliente.numeroDocumento || userCliente.documentoNumero || '1234567')
  };

  const rawItems =
    Array.isArray(userData.items) && userData.items.length > 0
      ? userData.items
      : Array.isArray(inputBody?.items) && inputBody.items.length > 0
        ? inputBody.items
        : [
            {
              codigo: 'HON-001',
              descripcion: 'Honorarios notariales por protocolización y escrituración pública',
              observacion: 'Escritura pública de transferencia de inmueble',
              unidadMedida: 77,
              cantidad: 1,
              precioUnitario: 1500000,
              ivaTipo: 1,
              ivaBase: 100,
              ivaProporcion: 100,
              iva: 10
            },
            {
              codigo: 'CERT-002',
              descripcion: 'Certificación notarial de firmas y documentos',
              observacion: 'Certificación de firmas de comparecientes en contrato privado',
              unidadMedida: 77,
              cantidad: 1,
              precioUnitario: 150000,
              ivaTipo: 1,
              ivaBase: 100,
              ivaProporcion: 100,
              iva: 10
            }
          ];

  const items = rawItems.map((item: any, idx: number) => ({
    codigo: String(item.codigo || `ITEM-${idx + 1}`),
    descripcion: String(item.descripcion || 'Servicio Notarial Profesional'),
    observacion: String(item.observacion || ''),
    partidaArancelaria: Number(item.partidaArancelaria || 0),
    ncm: Number(item.ncm || 0),
    unidadMedida: Number(item.unidadMedida || 77),
    cantidad: Number(item.cantidad || 1),
    precioUnitario: Number(item.precioUnitario || 100000),
    cambio: Number(item.cambio || 0),
    descuento: Number(item.descuento || 0),
    anticipo: Number(item.anticipo || 0),
    pais: String(item.pais || 'PRY'),
    paisDescripcion: String(item.paisDescripcion || 'Paraguay'),
    tolerancia: Number(item.tolerancia || 0),
    toleranciaCantidad: Number(item.toleranciaCantidad || 0),
    toleranciaPorcentaje: Number(item.toleranciaPorcentaje || 0),
    cdcAnticipo: Number(item.cdcAnticipo || 0),
    ivaTipo: Number(item.ivaTipo || 1),
    ivaBase: Number(item.ivaBase ?? 100),
    ivaProporcion: Number(item.ivaProporcion ?? 100),
    iva: Number(item.iva ?? 10)
  }));

  const totalItems = items.reduce((acc: number, it: any) => acc + Number(it.cantidad) * Number(it.precioUnitario), 0);
  const codigoSeguridad = generarCodigoSeguridad9Digitos();

  const data = {
    tipoDocumento: Number(userData.tipoDocumento || 1),
    establecimiento: String(userData.establecimiento || params.establecimientos[0].codigo || '001'),
    punto: String(userData.punto || '001'),
    numero: Number(userData.numero || Math.floor(2 + Math.random() * 90000)),
    codigoSeguridad,
    dCodSeg: String(codigoSeguridad),
    descripcion: String(userData.descripcion || 'Servicios Notariales y Protocolización'),
    observacion: String(userData.observacion || 'Facturación Electrónica SIFEN v150'),
    fecha: fechaFacturaIso,
    dFeEmiDE: fechaFacturaIso,
    fecFirma: fechaEnvioIso,
    tipoEmision: Number(userData.tipoEmision || 1),
    tipoTransaccion: Number(userData.tipoTransaccion || 1),
    tipoImpuesto: Number(userData.tipoImpuesto || 1),
    moneda: String(userData.moneda || 'PYG'),
    presencia: Number(userData.presencia ?? 1),
    factura: {
      presencia: Number(userData.factura?.presencia ?? 1),
      fechaEnvio: fechaEnvioIso
    },
    cliente,
    condicion: userData.condicion || {
      tipo: 1,
      entregas: [{ tipo: 1, tipoDescripcion: 'Efectivo', monto: totalItems, moneda: 'PYG' }]
    },
    items
  };

  return { params, data };
}
