import crypto from 'crypto';
import { inicializarMonkeyPatchXmlSign } from './xmlSignMonkeyPatch.js';

// Activar monkey patch en runtime antes de inicializar o invocar facturacionelectronicapy-xmlsign
inicializarMonkeyPatchXmlSign();

import xmlgen from 'facturacionelectronicapy-xmlgen';
import xmlsign from 'facturacionelectronicapy-xmlsign';
import qrgen from 'facturacionelectronicapy-qrgen';
import setApi from 'facturacionelectronicapy-setapi';
import { KudePdfService } from './kudePdfService.js';
import { EmpresaTenant } from './tenantService.js';

// Soporte bidireccional para interoperabilidad ESM / CommonJS
const xmlgenLib: any = (xmlgen as any)?.default || xmlgen;
const xmlsignLib: any = (xmlsign as any)?.default || xmlsign;
const qrgenLib: any = (qrgen as any)?.default || qrgen;
const setApiLib: any = (setApi as any)?.default || setApi;

export interface GenerarDocumentoResponse {
  cdc: string;
  xml: string;
}

export interface EnviarSetResponse {
  success: boolean;
  ambiente: 'test' | 'prod';
  cdc: string;
  idEnvio: number;
  esMock?: boolean;
  codigoRespuesta?: string;
  mensajeRespuesta?: string;
  fechaProcesamiento?: string;
  numeroTicket?: string;
  numeroProtocolo?: string;
  dProtAut?: string;
  estadoDocumento?: string;
  qr?: {
    url: string;
    idCSC: string;
  };
  kudeData?: any;
  pdfBase64?: string;
  enlaceDescargaPdf?: string;
  detallesSifen?: any;
  respuestaRaw?: any;
  xml_firmado?: string;
  xml_con_qr?: string;
}

export interface OpcionesTransmision {
  mockResponse?: boolean;
  idCSC?: string;
  csc?: string;
  datosFactura?: any;
  empresa?: EmpresaTenant | any;
  [key: string]: any;
}

/**
 * Servicio central para la integración con Facturación Electrónica SIFEN (Paraguay).
 * Encapsula:
 * - facturacionelectronicapy-xmlgen: Generación del XML DE v150 y cálculo del CDC (44 dígitos).
 * - facturacionelectronicapy-xmlsign: Firma digital XMLDSig con certificado .p12 / .pfx.
 * - facturacionelectronicapy-qrgen: Generación de la URL/código QR oficial.
 * - Transmisión directa SOAP 1.2 + mTLS hacia los Web Services de la DNIT / SET.
 */
export class SifenCoreService {
  /**
   * Genera el Documento Electrónico (DE) v150 a partir de parámetros del emisor y datos del documento.
   * Normaliza campos antes de firmar para evitar rechazos 0160 en cualquier inquilino.
   */
  public static async generarDocumentoElectronico(
    params: any,
    data: any
  ): Promise<GenerarDocumentoResponse> {
    try {
      const codSeg = String(
        data?.codigoSeguridad ||
          data?.dCodSeg ||
          Math.floor(100000000 + Math.random() * 900000000)
      )
        .replace(/\D/g, '')
        .padStart(9, '0')
        .slice(0, 9);

      const safeData = {
        ...data,
        codigoSeguridad: Number(codSeg),
        dCodSeg: codSeg
      };

      let xml: string = await xmlgenLib.generateXMLDE(params, safeData);

      if (!xml || typeof xml !== 'string') {
        throw new Error('La librería xmlgen no retornó una cadena XML válida.');
      }

      xml = xml.replace(
        /<dCodSeg>(?:undefined|null|\s*)<\/dCodSeg>/gi,
        `<dCodSeg>${codSeg}</dCodSeg>`
      );

      // dFecEmNR en SIFEN v150 (E010) exige formato fecha AAAA-MM-DD (10 caracteres), sin hora
      xml = xml.replace(
        /<dFecEmNR>\s*(\d{4}-\d{2}-\d{2})(?:[^<]*)<\/dFecEmNR>/gi,
        '<dFecEmNR>$1</dFecEmNR>'
      );
xml = xml.replace(/<dMonTiPag>(\d+)\.0+<\/dMonTiPag>/gi, '<dMonTiPag>$1</dMonTiPag>');
      xml = xml.replace(/<(dBasGravIVA|dLiqIVAItem)>([\d.]+)<\/\1>/gi, (_m, tag, val) => `<${tag}>${Math.round(Number(val))}</${tag}>`);
      // Evitar saltos de línea/tabs dentro de campos de texto (los patrones XSD preservan espacios)
      xml = xml.replace(/<([A-Za-z0-9:]+)>([^<]*\S[^<]*)<\/\1>/g, (_m, tag, content) => {
        const limpio = content.replace(/[\r\n\t]+/g, ' ').replace(/ {2,}/g, ' ').trim();
        return `<${tag}>${limpio}</${tag}>`;
      });

      const matchDe = xml.match(/<DE\s+[^>]*Id="([^"]+)"/i);
      if (matchDe) {
        const idActual = matchDe[1];
        const rucBase = String(params?.ruc || '0')
          .split('-')[0]
          .replace(/\D/g, '')
          .padStart(8, '0')
          .slice(0, 8);
        const dvRuc =
          String(params?.dveruc || params?.ruc?.split('-')?.[1] || '0')
            .replace(/\D/g, '')
            .slice(0, 1) || '0';

        const tipoDe = String(data?.tipoDocumento || '1').padStart(2, '0').slice(0, 2);
        const est = String(data?.establecimiento || '001')
          .replace(/\D/g, '')
          .padStart(3, '0')
          .slice(0, 3);
        const pun = String(data?.punto || '001')
          .replace(/\D/g, '')
          .padStart(3, '0')
          .slice(0, 3);
        const num = String(data?.numero || '1')
          .replace(/\D/g, '')
          .padStart(7, '0')
          .slice(0, 7);
        const tipoCont = String(params?.tipoContribuyente || '2').slice(0, 1);
        const fechaRaw = String(
          data?.fecha || data?.dFeEmiDE || new Date().toISOString().slice(0, 10)
        );
        const fecha8 = fechaRaw.replace(/\D/g, '').slice(0, 8).padEnd(8, '0');
        const tipoEmision = String(data?.tipoEmision || '1').slice(0, 1);

        const base43 =
          `${tipoDe}${rucBase}${dvRuc}${est}${pun}${num}${tipoCont}${fecha8}${tipoEmision}${codSeg}`.slice(
            0,
            43
          );

        let sum = 0;
        let k = 2;
        for (let i = base43.length - 1; i >= 0; i--) {
          sum += Number(base43[i]) * k;
          k = k === 11 ? 2 : k + 1;
        }
        const resto = sum % 11;
        const dvCdc = String(resto > 1 ? 11 - resto : 0);
        const cdcArmado = `${base43}${dvCdc}`;

        xml = xml.replace(`Id="${idActual}"`, `Id="${cdcArmado}"`);
        xml = xml.replace(/<dDVId>[^<]*<\/dDVId>/i, `<dDVId>${dvCdc}</dDVId>`);
      }

      const matchCdc =
        xml.match(/<DE\s+[^>]*Id="([0-9]{44})"/i) || xml.match(/Id="([0-9]{44})"/i);
      const cdc = matchCdc ? matchCdc[1] : '';

      if (cdc.length !== 44) {
        throw new Error(`CDC inválido tras generar XML (${cdc.length} dígitos): ${cdc}`);
      }

      return { cdc, xml };
    } catch (error: any) {
      throw new Error(
        `Error al generar Documento Electrónico SIFEN (v150): ${error.message || error}`
      );
    }
  }

  /**
   * Firma digitalmente el archivo XML utilizando un certificado .p12 / .pfx y su contraseña.
   */
  public static async firmarDocumento(
    xml: string,
    certBufferOrPath: string | Buffer,
    password: string
  ): Promise<string> {
    inicializarMonkeyPatchXmlSign();
    try {
      const xmlFirmado: string = await xmlsignLib.signXML(xml, certBufferOrPath, password, true);
      return xmlFirmado;
    } catch (error: any) {
      try {
        const xmlFirmadoFallback: string = await xmlsignLib.signXML(
          xml,
          certBufferOrPath,
          password
        );
        return xmlFirmadoFallback;
      } catch (err2: any) {
        throw new Error(
          `Error al firmar documento XML con certificado: ${error.message || err2.message || error}`
        );
      }
    }
  }

  /**
   * Agrega el código QR oficial exigido por SIFEN a un documento XML previamente firmado.
   */
  public static async agregarQR(
    xmlFirmado: string,
    idCSC: string | number,
    csc: string,
    env: 'test' | 'prod' = 'test'
  ): Promise<string> {
    try {
      const xmlConQR: string = await qrgenLib.generateQR(xmlFirmado, idCSC, csc, env);
      return xmlConQR;
    } catch (error: any) {
      throw new Error(
        `Error al generar código QR para el documento SIFEN: ${error.message || error}`
      );
    }
  }

  /**
   * Inserta el nodo obligatorio <gCamFuFD><dCarQR>...</dCarQR></gCamFuFD> ANTES de transmitir,
   * sin reformatear ni alterar los bytes firmados dentro de <DE> y <Signature>.
   */
  public static async transmitirDocumentoElectronico(
    xmlFirmado: string,
    certPath: string,
    password: string,
    env: 'test' | 'prod' = 'test',
    id?: number,
    opciones?: OpcionesTransmision
  ): Promise<EnviarSetResponse> {
    inicializarMonkeyPatchXmlSign();

    const idEnvio = id || Math.floor(Date.now() / 1000);

    // Extraer CDC del XML firmado
    const matchCdc =
      xmlFirmado.match(/<DE\s+[^>]*Id="([0-9]{44})"/i) || xmlFirmado.match(/Id="([0-9]{44})"/i);
    const cdc = matchCdc ? matchCdc[1] : '';

    // 1. Generar e inyectar el QR obligatorio (<gCamFuFD><dCarQR>) ANTES de enviar a SIFEN
    let idCSC = (opciones?.idCSC || process.env.SIFEN_CSC_ID || '0001').trim();
    if (!idCSC || idCSC === 'undefined' || idCSC === 'null') {
      idCSC = '0001';
    }
    if (idCSC.length < 4) {
      idCSC = idCSC.padStart(4, '0');
    }

    let csc = (opciones?.csc || process.env.SIFEN_CSC || 'ABCD1234567890').trim();
    if (!csc || csc === 'undefined' || csc === 'null') {
      csc = 'ABCD1234567890';
    }

    let qrUrl = '';

    try {
      console.log(`📱 Generando código QR con facturacionelectronicapy-qrgen [IdCSC: ${idCSC}]...`);
      const xmlQrTemp: string = await qrgenLib.generateQR(xmlFirmado, idCSC, csc, env);
      const matchQr = xmlQrTemp.match(/<dCarQR[^>]*>([\s\S]*?)<\/dCarQR>/i);
      if (matchQr && matchQr[1]) {
        qrUrl = matchQr[1].trim().replace(/&amp;/g, '&');
      }
      console.log('✅ Código QR generado por qrgen.');
    } catch (qrError: any) {
      console.warn(
        '⚠️ No se pudo generar código QR con la librería qrgen:',
        qrError?.message || qrError
      );
    }

    if (
      !qrUrl ||
      qrUrl.includes('undefined') ||
      qrUrl.includes('null') ||
      !qrUrl.startsWith('http')
    ) {
      console.log(
        '🔧 URL de QR inválida. Reconstruyendo URL canónica oficial de la SET...'
      );
      qrUrl = SifenCoreService.construirUrlQrOficial(cdc, xmlFirmado, idCSC, csc, env);
    }

    qrUrl = qrUrl.replace(/undefined/g, '0001').replace(/null/g, '0001');
    const qrUrlEscapado = qrUrl.replace(/&amp;/g, '&').replace(/&/g, '&amp;');

    // Preservar <DE> y <Signature> byte-a-byte: insertar <gCamFuFD> justo antes de </rDE>
    let xmlConQR = xmlFirmado;
    if (xmlConQR.includes('<dCarQR>')) {
      xmlConQR = xmlConQR.replace(
        /<dCarQR[^>]*>[\s\S]*?<\/dCarQR>/i,
        `<dCarQR>${qrUrlEscapado}</dCarQR>`
      );
    } else if (xmlConQR.includes('</gCamFuFD>')) {
      xmlConQR = xmlConQR.replace(
        '</gCamFuFD>',
        `<dCarQR>${qrUrlEscapado}</dCarQR></gCamFuFD>`
      );
    } else if (xmlConQR.includes('</rDE>')) {
      xmlConQR = xmlConQR.replace(
        '</rDE>',
        `<gCamFuFD><dCarQR>${qrUrlEscapado}</dCarQR></gCamFuFD></rDE>`
      );
    }

    // Flag de bypass: variable de entorno USE_MOCK_SIFEN_RESPONSE o parámetro explícito
   const useMock =
      opciones?.mockResponse !== undefined
        ? Boolean(opciones.mockResponse)
        : process.env.USE_MOCK_SIFEN_RESPONSE?.trim().toLowerCase() === 'true';

    let dCodRes = '';
    let dMsgRes = '';
    let dFecProc = '';
    let dProtAut = '';
    let dEstRes = '';
    let detallesSifen: any = null;
    let respuestaRaw: any = null;

    if (useMock) {
      console.log(`🛡️ [BYPASS ACTIVO] Simulando respuesta de éxito total de SIFEN para CDC: ${cdc}`);
      dCodRes = '0300';
      dMsgRes = 'Aprobado';
      dProtAut = '987654321';
      dFecProc = new Date().toISOString();
      dEstRes = 'Aprobado';
      detallesSifen = {
        dCodRes: '0300',
        dMsgRes: 'Aprobado',
        dFecProc,
        rProtDe: {
          dProtAut,
          dFecProc,
          gResProc: {
            dCodRes: '0300',
            dMsgRes: 'Aprobado',
            dEstRes: 'Aprobado'
          }
        }
      };
      respuestaRaw = {
        rRetEnviDe: detallesSifen,
        mockInfo: 'Respuesta simulada con éxito total para Fase 2 (QR y KUDE) sin bloqueo mTLS de la SET'
      };
   } else {
      const xmlParaEnviar = `<?xml version="1.0" encoding="UTF-8"?>\n${xmlConQR.replace(/^<\?xml[^>]*\?>\s*/i, '').trim()}`;

      if (env === 'prod') {
        console.log(
          `📡 Transmitiendo DE por LOTE a la SET [Env: prod] [ID: ${idEnvio}] [CDC: ${cdc}]...`
        );
        const respLote = await setApiLib.recibeLote(
          idEnvio,
          [xmlParaEnviar],
          env,
          certPath,
          password
        );
        console.log('📥 Respuesta recibeLote SIFEN:', JSON.stringify(respLote, null, 2));

        const loteBody =
          respLote?.rResEnviLoteDe ||
          respLote?.['ns2:rResEnviLoteDe'] ||
          respLote;
        const codLote = String(
          loteBody?.dCodRes || loteBody?.['ns2:dCodRes'] || ''
        );
        const msgLote = String(
          loteBody?.dMsgRes || loteBody?.['ns2:dMsgRes'] || 'Sin mensaje de SIFEN'
        );
        const protConsLote = String(
          loteBody?.dProtConsLote || loteBody?.['ns2:dProtConsLote'] || ''
        );

        if (codLote !== '0300' || !protConsLote) {
          dCodRes = codLote || 'ERROR_LOTE';
          dMsgRes = msgLote;
          dFecProc =
            loteBody?.dFecProc ||
            loteBody?.['ns2:dFecProc'] ||
            new Date().toISOString();
          dProtAut = '';
          dEstRes = 'Rechazado';
          detallesSifen = loteBody;
          respuestaRaw = respLote;
        } else {
          let respConsulta: any = null;
          let consultaBody: any = null;
          let codResLot = '0361';

          for (let intento = 1; intento <= 4; intento++) {
            await new Promise((resolve) => setTimeout(resolve, 2500));
            console.log(
              `🔍 Consultando lote ${protConsLote} (intento ${intento}/4)...`
            );
            respConsulta = await setApiLib.consultaLote(
              idEnvio + intento,
              protConsLote,
              env,
              certPath,
              password
            );
            consultaBody =
              respConsulta?.rResEnviConsLoteDe ||
              respConsulta?.['ns2:rResEnviConsLoteDe'] ||
              respConsulta;
            codResLot = String(
              consultaBody?.dCodResLot || consultaBody?.['ns2:dCodResLot'] || ''
            );
            console.log(
              `📥 Respuesta consultaLote (intento ${intento}):`,
              JSON.stringify(respConsulta, null, 2)
            );
            if (codResLot !== '0361') break;
          }

          if (codResLot === '0362') {
            const listaRes =
              consultaBody?.gResProcLote || consultaBody?.['ns2:gResProcLote'];
            const itemRes = Array.isArray(listaRes)
              ? listaRes.find((x: any) => (x?.id || x?.['ns2:id']) === cdc) || listaRes[0]
              : listaRes;
            const resProcRaw =
              itemRes?.gResProc || itemRes?.['ns2:gResProc'];
            const resProc = Array.isArray(resProcRaw) ? resProcRaw[0] : resProcRaw;

            dCodRes = String(
              resProc?.dCodRes || resProc?.['ns2:dCodRes'] || 'DESCONOCIDO'
            );
            dMsgRes = String(
              resProc?.dMsgRes || resProc?.['ns2:dMsgRes'] || 'Sin mensaje de SIFEN'
            );
            dFecProc =
              consultaBody?.dFecProc ||
              consultaBody?.['ns2:dFecProc'] ||
              new Date().toISOString();
            dProtAut = String(
              itemRes?.dProtAut || itemRes?.['ns2:dProtAut'] || ''
            );
            dEstRes = String(
              itemRes?.dEstRes ||
                itemRes?.['ns2:dEstRes'] ||
                (dCodRes === '0260' ? 'Aprobado' : 'Rechazado')
            );
            detallesSifen = itemRes || consultaBody;
          } else {
            dCodRes = codResLot || '0361';
            dMsgRes = String(
              consultaBody?.dMsgResLot ||
                consultaBody?.['ns2:dMsgResLot'] ||
                `Lote ${protConsLote} aún en procesamiento en SIFEN`
            );
            dFecProc =
              consultaBody?.dFecProc ||
              consultaBody?.['ns2:dFecProc'] ||
              new Date().toISOString();
            dProtAut = '';
            dEstRes = codResLot === '0361' ? 'En procesamiento' : 'Rechazado';
            detallesSifen = { dProtConsLote: protConsLote, ...consultaBody };
          }
          respuestaRaw = { recibeLote: respLote, consultaLote: respConsulta };
        }
      } else {
        console.log(
          `📡 Transmitiendo DE a la SET (mTLS directo + QR) [Env: ${env}] [ID: ${idEnvio}] [CDC: ${cdc}]...`
        );
        const respuestaSet = await setApiLib.recibe(
          idEnvio,
          xmlParaEnviar,
          env,
          certPath,
          password
        );
        console.log('📥 Respuesta recibida de SIFEN:', JSON.stringify(respuestaSet, null, 2));

        const bodyData =
          respuestaSet?.rRetEnviDe ||
          respuestaSet?.['ns2:rRetEnviDe'] ||
          respuestaSet;
        const protDe =
          bodyData?.rProtDe ||
          bodyData?.['ns2:rProtDe'] ||
          bodyData;
        const resProc =
          protDe?.gResProc ||
          protDe?.['ns2:gResProc'] ||
          bodyData?.gResProc ||
          bodyData?.['ns2:gResProc'];

        dCodRes =
          resProc?.dCodRes ||
          resProc?.['ns2:dCodRes'] ||
          bodyData?.dCodRes ||
          bodyData?.['ns2:dCodRes'] ||
          bodyData?.dCodResLot ||
          'DESCONOCIDO';
        dMsgRes =
          resProc?.dMsgRes ||
          resProc?.['ns2:dMsgRes'] ||
          bodyData?.dMsgRes ||
          bodyData?.['ns2:dMsgRes'] ||
          bodyData?.dMsgResLot ||
          'Sin mensaje de SIFEN';
        dFecProc =
          protDe?.dFecProc ||
          protDe?.['ns2:dFecProc'] ||
          bodyData?.dFecProc ||
          new Date().toISOString();
        dProtAut =
          protDe?.dProtAut ||
          protDe?.['ns2:dProtAut'] ||
          bodyData?.dProtAut ||
          bodyData?.dId ||
          '';
        dEstRes =
          protDe?.dEstRes ||
          protDe?.['ns2:dEstRes'] ||
          resProc?.dEstRes ||
          (dCodRes === '0300'
            ? 'Aprobado'
            : dCodRes === '0260'
              ? 'Aprobado'
              : 'Rechazado');

        detallesSifen = resProc || bodyData;
        respuestaRaw = respuestaSet;
      }
    }

    // 2. Preparar estructura canónica para el renderizado del KUDE
    const extraerTag = (tag: string, fallback: string): string => {
      const m = xmlFirmado.match(new RegExp(`<${tag}>([^<]+)</${tag}>`, 'i'));
      return m ? m[1].trim() : fallback;
    };

    const totGral = Number(extraerTag('dTotGralOpe', '100000')) || 100000;
    const totIva = Number(extraerTag('dTotIVA', '9091')) || 9091;
    const sub10 = Number(extraerTag('dSub10', String(totGral))) || totGral;
    const iva10 = Number(extraerTag('dIVA10', String(totIva))) || totIva;
    const rucRecXml = extraerTag('dRucRec', extraerTag('dNumIDRec', '44444401-7'));
    const nomRecXml = extraerTag('dNomRec', 'CLIENTE PRUEBA S.A.');

   const isAprobado =
      dCodRes === '0260' ||
      (useMock && dCodRes === '0300') ||
      dEstRes.toLowerCase().startsWith('aprobado');
    const protocoloFinal = useMock ? dProtAut || '987654321' : dProtAut;
    const estadoFinal = dEstRes || (useMock ? 'Aprobado' : 'Rechazado');
const xmlFuente = xmlFirmado;
    const extraerDeBloque = (bloque: string, tag: string, fallback = ''): string => {
      const m = bloque.match(new RegExp(`<${tag}>([\\s\\S]*?)<\\/${tag}>`, 'i'));
      return m ? m[1].trim() : fallback;
    };

    const bloquesItems = xmlFuente.match(/<gCamItem>[\s\S]*?<\/gCamItem>/gi) || [];
    const itemsKude = bloquesItems.map((bloque, idx) => {
      const tasaIva = Number(extraerDeBloque(bloque, 'dTasaIVA', '10'));
      const totalItem = Number(extraerDeBloque(bloque, 'dTotOpeItem', '0'));
      return {
        codigo: extraerDeBloque(bloque, 'dCodInt', String(idx + 1).padStart(3, '0')),
        descripcion: extraerDeBloque(bloque, 'dDesProSer', 'Servicio / Producto'),
        cantidad: Number(extraerDeBloque(bloque, 'dCantProSer', '1')),
        precioUnitario: Number(extraerDeBloque(bloque, 'dPUniProSer', '0')),
        tasaIva,
        exentas: tasaIva === 0 ? totalItem : 0,
        iva5: tasaIva === 5 ? totalItem : 0,
        iva10: tasaIva === 10 ? totalItem : 0,
        total: totalItem
      };
    });

    const codActEco = extraerTag('cActEco', '');
    const desActEco = extraerTag('dDesActEco', '');
    const actividadEconomicaTexto =
      codActEco && desActEco ? `${codActEco} - ${desActEco}` : desActEco || codActEco;
    
    const kudeData = {
      cdc,
     tipoDocumento: extraerTag('dDesTiDE', 'Factura Electrónica'),
      timbradoNumero: extraerTag('dNumTim', '12567890'),
      timbradoFecha: extraerTag('dFeIniT', ''),
      items: itemsKude,
      establecimiento: extraerTag('dEst', '001'),
      puntoExpedicion: extraerTag('dPunExp', '001'),
      numeroDocumento: extraerTag('dNumDoc', '0000001'),
      fechaEmision: extraerTag('dFeEmiDE', new Date().toISOString()),
      condicionVenta: extraerTag('dDCondOpe', 'Contado'),
      moneda: extraerTag('cMoneOpe', 'PYG'),
      emisor: {
        ruc: opciones?.empresa?.ruc || '80012345-6',
        razonSocial: opciones?.empresa?.razonSocial || 'EMPRESA DEMO S.A.',
        nombreFantasia:
          opciones?.empresa?.nombreFantasia || opciones?.empresa?.razonSocial || 'DEMO SIFEN',
        direccion: opciones?.empresa?.direccion || 'Avda. Mariscal López 1234',
        telefono: opciones?.empresa?.telefono || '021-123456',
        correo: opciones?.empresa?.correo || 'facturacion@empresa.com.py',
        actividadEconomica: actividadEconomicaTexto,
      },
      receptor: {
        ruc: rucRecXml,
        razonSocial: nomRecXml,
        direccion: extraerTag('dDirRec', 'Calle Palma 456'),
       telefono: extraerTag('dTelRec', '')
      },
      totales: {
        subtotalExento: Number(extraerTag('dSubExe', '0')) || 0,
        subtotal5: Number(extraerTag('dSub5', '0')) || 0,
        subtotal10: sub10,
        totalIva5: Number(extraerTag('dIVA5', '0')) || 0,
        totalIva10: iva10,
        totalIva: totIva,
        totalGeneral: totGral,
     totalEnLetras: SifenCoreService.numeroALetrasGuaranies(totGral)
      },
      datosAprobacion: {
        numeroProtocolo: protocoloFinal,
        dProtAut: protocoloFinal,
        fechaAutorizacion: dFecProc,
        estado: estadoFinal,
        codigoRespuesta: dCodRes,
        mensajeRespuesta: dMsgRes
      },
      sifen: {
        codigoRespuesta: dCodRes,
        mensajeRespuesta: dMsgRes,
        numeroProtocolo: protocoloFinal,
        dProtAut: protocoloFinal,
        fechaAutorizacion: dFecProc,
        estado: estadoFinal
      },
      qr: {
        url: qrUrl,
        idCSC: idCSC
      },
      dProtAut: protocoloFinal
    };

    // 3. Generación gráfica del KUDE (PDF)
    let pdfBase64 = '';
    let enlaceDescargaPdf = '';
    try {
      console.log(`📄 Generando documento gráfico KUDE (PDF) para CDC: ${cdc}...`);
      const resPdf = await KudePdfService.generarKudePdf(kudeData);
      pdfBase64 = resPdf.base64;
      enlaceDescargaPdf = resPdf.downloadUrl;
      console.log('✅ KUDE PDF generado exitosamente.');
    } catch (pdfError: any) {
      console.warn('⚠️ No se pudo generar PDF del KUDE:', pdfError?.message || pdfError);
    }

    return {
      success: isAprobado,
      ambiente: env,
      cdc,
      idEnvio,
      esMock: useMock,
      codigoRespuesta: dCodRes,
      mensajeRespuesta: dMsgRes,
      fechaProcesamiento: dFecProc,
      numeroTicket: protocoloFinal,
      numeroProtocolo: protocoloFinal,
      dProtAut: protocoloFinal,
      estadoDocumento: estadoFinal,
      qr: {
        url: qrUrl,
        idCSC: idCSC
      },
      kudeData,
      pdfBase64,
      enlaceDescargaPdf,
      detallesSifen,
      respuestaRaw,
      xml_firmado: xmlFirmado,
      xml_con_qr: xmlConQR
    };
  }

  /**
   * Envío directo SOAP 1.2 + mTLS hacia SIFEN (sync/recibe.wsdl) usando el .p12 del inquilino.
   * Envía <rDE> directamente dentro de <xDE> (sin CDATA) y con <gCamFuFD><dCarQR> incluido.
   */
  private static async enviarRecibeDirectoMtls(
    idEnvio: number,
    xmlConQR: string,
    certPath: string,
    password: string,
    env: 'test' | 'prod',
    timeoutMs: number = 45000
  ): Promise<any> {
    const https = await import('https');
    const fs = await import('fs');
    const forgeModuleName: string = 'node-forge';
const forgeModule: any = await import(forgeModuleName);
    const forge = forgeModule?.default || forgeModule;
    const { XMLParser } = await import('fast-xml-parser');

    const p12Der = fs.readFileSync(certPath).toString('binary');
    const p12Asn1 = forge.asn1.fromDer(p12Der);
    const p12 = forge.pkcs12.pkcs12FromAsn1(p12Asn1, password);

    let keyPem = '';
    const certChainPem: string[] = [];

    for (const safeContents of p12.safeContents) {
      for (const safeBag of safeContents.safeBags) {
        if (
          safeBag.type === forge.pki.oids.pkcs8ShroudedKeyBag ||
          safeBag.type === forge.pki.oids.keyBag
        ) {
          if (safeBag.key) {
            keyPem = forge.pki.privateKeyToPem(safeBag.key);
          }
        } else if (safeBag.type === forge.pki.oids.certBag && safeBag.cert) {
          certChainPem.push(forge.pki.certificateToPem(safeBag.cert));
        }
      }
    }

    if (!keyPem || certChainPem.length === 0) {
      throw new Error('No se pudo extraer clave privada o certificado desde el .p12 del inquilino.');
    }

    const xmlLimpio = xmlConQR.replace(/^<\?xml[^>]*\?>\s*/i, '').trim();

    if (!xmlLimpio.includes('<rDE') || !xmlLimpio.includes('<Signature') || !xmlLimpio.includes('<dCarQR>')) {
      throw new Error('El XML a transmitir está incompleto: falta <rDE>, <Signature> o <dCarQR>.');
    }

    const soapEnvelope =
      `<?xml version="1.0" encoding="UTF-8"?>` +
      `<env:Envelope xmlns:env="http://www.w3.org/2003/05/soap-envelope">` +
      `<env:Header/>` +
      `<env:Body>` +
      `<rEnviDe xmlns="http://ekuatia.set.gov.py/sifen/xsd">` +
      `<dId>${idEnvio}</dId>` +
      `<xDE>${xmlLimpio}</xDE>` +
      `</rEnviDe>` +
      `</env:Body>` +
      `</env:Envelope>`;
const { validateSifenXml } = await import('./sifenSchemaValidator.js');
    const valDe = await validateSifenXml(xmlLimpio, 'siRecepDE');
    console.log('🧪 Validación XSD siRecepDE:', JSON.stringify(valDe, null, 2));
    console.log(
      `📤 Sobre SOAP listo [bytes: ${Buffer.byteLength(soapEnvelope, 'utf8')}] [incluyeQR: ${xmlLimpio.includes('<gCamFuFD>')}] [dFecEmNR: ${(xmlLimpio.match(/<dFecEmNR>([^<]+)<\/dFecEmNR>/i) || [])[1] || 'N/A'}]`
    );

    const endpoint =
      env === 'prod'
        ? 'https://sifen.set.gov.py/de/ws/sync/recibe'
        : 'https://sifen-test.set.gov.py/de/ws/sync/recibe';

    const parsedUrl = new URL(endpoint);
    let httpStatusCode = 200;

    const rawResponse: string = await new Promise((resolve, reject) => {
      const req = https.request(
        {
          hostname: parsedUrl.hostname,
          port: 443,
          path: parsedUrl.pathname,
          method: 'POST',
          key: keyPem,
          cert: certChainPem.join('\n'),
          rejectUnauthorized: true,
          timeout: timeoutMs,
          headers: {
            'Content-Type': 'application/soap+xml; charset=utf-8',
            'Content-Length': Buffer.byteLength(soapEnvelope, 'utf8')
          }
        },
        (res) => {
          httpStatusCode = res.statusCode || 200;
          let data = '';
          res.on('data', (chunk) => {
            data += chunk.toString('utf8');
          });
          res.on('end', () => resolve(data));
        }
      );

      req.on('timeout', () => {
        req.destroy();
        reject(new Error(`Timeout (${timeoutMs}ms) conectando a SIFEN ${endpoint}`));
      });
      req.on('error', reject);
      req.write(soapEnvelope, 'utf8');
      req.end();
    });

    console.log(`📥 HTTP ${httpStatusCode} - XML crudo de SIFEN:`, rawResponse);

    const parser = new XMLParser({ ignoreAttributes: false, removeNSPrefix: false });
    const parsed = parser.parse(rawResponse);
    const body =
      parsed?.['env:Envelope']?.['env:Body'] ||
      parsed?.['soap:Envelope']?.['soap:Body'] ||
      parsed?.Envelope?.Body ||
      parsed;

    return {
      ...body,
      statusCode: httpStatusCode,
      id: idEnvio,
      rawXml: rawResponse
    };
  }

  /**
   * Construye la URL canónica y oficial de consulta QR según el Manual Técnico SIFEN v150.
   */
  public static construirUrlQrOficial(
    cdc: string,
    xml: string,
    idCSC: string = '0001',
    csc: string = 'ABCD1234567890',
    env: 'test' | 'prod' = 'test'
  ): string {
    const baseConsultas =
      env === 'prod'
        ? 'https://ekuatia.set.gov.py/consultas/qr'
        : 'https://ekuatia.set.gov.py/consultas-test/qr';

    const nVersion = '150';

    const matchFec = xml.match(/<dFeEmiDE>([^<]+)<\/dFeEmiDE>/i);
    const fechaEmision = matchFec ? matchFec[1].trim() : new Date().toISOString();
    const dFeEmiDE = Buffer.from(fechaEmision, 'utf8').toString('hex');

    const matchRucTag = xml.match(/<dRucRec>([^<]+)<\/dRucRec>/i);
    const matchDocTag = xml.match(/<dNumIDRec>([^<]+)<\/dNumIDRec>/i);
    const receptorParam = matchRucTag
      ? `dRucRec=${matchRucTag[1].trim()}`
      : `dNumIDRec=${matchDocTag ? matchDocTag[1].trim() : '0'}`;

    const matchTot =
      xml.match(/<dTotGralOpe>([^<]+)<\/dTotGralOpe>/i) ||
      xml.match(/<dTotalGs>([^<]+)<\/dTotalGs>/i);
    const dTotGralOpe = matchTot ? matchTot[1].trim() : '100000';

    const matchIva =
      xml.match(/<dTotIVA>([^<]+)<\/dTotIVA>/i) || xml.match(/<dIVA10>([^<]+)<\/dIVA10>/i);
    const dTotIVA = matchIva ? matchIva[1].trim() : '9091';

    const itemsMatches = xml.match(/<gCamItem>/gi);
    const cItems = itemsMatches ? String(itemsMatches.length) : '1';

    const matchDigest = xml.match(/<DigestValue>([^<]+)<\/DigestValue>/i);
    const digestValue = matchDigest ? matchDigest[1].trim() : 'abc1234567890';
    const dDigestHex = Buffer.from(digestValue, 'utf8').toString('hex');

    const idCscFinal = (idCSC || '0001').padStart(4, '0');
    const cscFinal = csc || 'ABCD1234567890';

    const paramString = `nVersion=${nVersion}&Id=${cdc}&dFeEmiDE=${dFeEmiDE}&${receptorParam}&dTotGralOpe=${dTotGralOpe}&dTotIVA=${dTotIVA}&cItems=${cItems}&DigestValue=${dDigestHex}&IdCSC=${idCscFinal}`;

    const cHashQR = crypto
      .createHash('sha256')
      .update(paramString + cscFinal)
      .digest('hex');

    return `${baseConsultas}?${paramString}&cHashQR=${cHashQR}`;
  }

  /**
   * Acceso directo a los métodos de comunicación de facturacionelectronicapy-setapi.
   */
  public static get setApi() {
    return setApiLib;
  }
   static numeroALetrasGuaranies(monto: number): string {
    const num = Math.round(Math.abs(Number(monto) || 0));
    if (num === 0) return 'CERO GUARANIES';
    if (num === 1) return 'UN GUARANI';

    const unidades = ['', 'UN', 'DOS', 'TRES', 'CUATRO', 'CINCO', 'SEIS', 'SIETE', 'OCHO', 'NUEVE'];
    const especiales = ['DIEZ', 'ONCE', 'DOCE', 'TRECE', 'CATORCE', 'QUINCE', 'DIECISEIS', 'DIECISIETE', 'DIECIOCHO', 'DIECINUEVE'];
    const decenas = ['', '', 'VEINTE', 'TREINTA', 'CUARENTA', 'CINCUENTA', 'SESENTA', 'SETENTA', 'OCHENTA', 'NOVENTA'];
    const centenas = ['', 'CIENTO', 'DOSCIENTOS', 'TRESCIENTOS', 'CUATROCIENTOS', 'QUINIENTOS', 'SEISCIENTOS', 'SETECIENTOS', 'OCHOCIENTOS', 'NOVECIENTOS'];

    const convertirGrupo = (n: number): string => {
      if (n === 0) return '';
      if (n === 100) return 'CIEN';

      let texto = '';
      const c = Math.floor(n / 100);
      const d = Math.floor((n % 100) / 10);
      const u = n % 10;
      const dosDigitos = n % 100;

      if (c > 0) {
        texto += `${centenas[c]} `;
      }

      if (dosDigitos >= 10 && dosDigitos <= 19) {
        texto += especiales[dosDigitos - 10];
      } else if (dosDigitos >= 20 && dosDigitos <= 29) {
        texto += u === 0 ? 'VEINTE' : (u === 1 ? 'VEINTIUN' : `VEINTI${unidades[u]}`);
      } else {
        if (d > 2) {
          texto += decenas[d];
          if (u > 0) texto += ' Y ';
        }
        if (u > 0) {
          texto += unidades[u];
        }
      }

      return texto.trim();
   };

    // Soporta hasta 999.999.999.999 (casi un billón de guaraníes)
    const milesDeMillones = Math.floor(num / 1000000000);
    const millones = Math.floor((num % 1000000000) / 1000000);
    const miles = Math.floor((num % 1000000) / 1000);
    const resto = num % 1000;

    const partes: string[] = [];

    if (milesDeMillones > 0) {
      partes.push(milesDeMillones === 1 ? 'MIL' : `${convertirGrupo(milesDeMillones)} MIL`);
      if (millones === 0) {
        partes.push('MILLONES');
      }
    }

    if (millones > 0) {
      if (millones === 1 && milesDeMillones === 0) {
        partes.push('UN MILLON');
      } else {
        partes.push(`${convertirGrupo(millones)} MILLONES`);
      }
    }

    if (miles > 0) {
      partes.push(miles === 1 ? 'MIL' : `${convertirGrupo(miles)} MIL`);
    }

    if (resto > 0) {
      partes.push(convertirGrupo(resto));
    }

    const textoFinal = partes.join(' ').trim();

    if ((milesDeMillones > 0 || millones > 0) && miles === 0 && resto === 0) {
      return `${textoFinal} DE GUARANIES`;
    }

    return `${textoFinal} GUARANIES`;
  }
}

export default SifenCoreService;
