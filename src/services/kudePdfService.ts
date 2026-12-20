import PdfPrinter from 'pdfmake';

/**
 * Cache en memoria para almacenar temporalmente los PDFs generados indexados por CDC.
 */
const pdfCache = new Map<string, { buffer: Buffer; timestamp: number }>();

// Limpieza periódica de PDFs antiguos en memoria (más de 1 hora)
setInterval(() => {
  const ahora = Date.now();
  for (const [cdc, item] of pdfCache.entries()) {
    if (ahora - item.timestamp > 3600000) {
      pdfCache.delete(cdc);
    }
  }
}, 600000);

// Paleta ejecutiva Negro, Gris y Rojo
const COLOR_NEGRO = '#111827';
const COLOR_ROJO = '#DC2626';
const COLOR_TEXTO = '#1F2937';
const COLOR_GRIS_TEXTO = '#4B5563';
const COLOR_GRIS_SUAVE = '#6B7280';
const COLOR_BORDE = '#D1D5DB';
const COLOR_FONDO_CLARO = '#F3F4F6';
const COLOR_FONDO_MUY_CLARO = '#F9FAFB';
const COLOR_FONDO_MEDIO = '#E5E7EB';

export class KudePdfService {
  /**
   * Formatea un CDC de 44 dígitos en bloques de 4 separados por guión para fácil lectura
   */
  public static formatearCdc(cdc: string): string {
    if (!cdc) return '';
    const clean = cdc.replace(/\D/g, '');
    const parts: string[] = [];
    for (let i = 0; i < clean.length; i += 4) {
      parts.push(clean.substring(i, i + 4));
    }
    return parts.join('-');
  }

  /**
   * Formatea fechas ISO (locales o UTC) a formato legible de Paraguay: DD/MM/YYYY HH:mm:ss
   */
  private static formatearFechaHoraPy(valor?: string): string {
    if (!valor) return '-';
    const limpio = String(valor).trim();

    // Si ya viene como ISO local sin zona (ej. 2026-12-20T02:59:20), no desplazar horas
    const matchLocal = limpio.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})$/);
    if (matchLocal) {
      const [, anio, mes, dia, hora, min, seg] = matchLocal;
      return `${dia}/${mes}/${anio} ${hora}:${min}:${seg}`;
    }

    const fecha = new Date(limpio);
    if (Number.isNaN(fecha.getTime())) return limpio;

    return new Intl.DateTimeFormat('es-PY', {
      timeZone: 'America/Asuncion',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false
    }).format(fecha);
  }

  /**
   * Formatea solo fecha (YYYY-MM-DD -> DD/MM/YYYY)
   */
  private static formatearFechaSimple(valor?: string): string {
    if (!valor) return '';
    const limpio = String(valor).trim();
    const match = limpio.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (match) {
      const [, anio, mes, dia] = match;
      return `${dia}/${mes}/${anio}`;
    }
    return limpio;
  }

  /**
   * Formatea montos en Guaraníes con separador de miles
   */
  private static formatearNumero(valor: any): string {
    const num = Number(valor || 0);
    return Number.isFinite(num) ? Math.round(num).toLocaleString('es-PY') : '0';
  }

  /**
   * Construye las filas de la tabla de ítems a partir de kudeData.items (o respaldo seguro)
   */
  private static construirFilasItems(kudeData: any, totales: any): any[] {
    const encabezado = [
      { text: 'Cód.', bold: true, alignment: 'center', fillColor: COLOR_NEGRO, color: 'white', margin: [2, 4, 2, 4] },
      { text: 'Descripción del Producto o Servicio', bold: true, fillColor: COLOR_NEGRO, color: 'white', margin: [2, 4, 2, 4] },
      { text: 'Cant.', bold: true, alignment: 'center', fillColor: COLOR_NEGRO, color: 'white', margin: [2, 4, 2, 4] },
      { text: 'P. Unitario', bold: true, alignment: 'right', fillColor: COLOR_NEGRO, color: 'white', margin: [2, 4, 2, 4] },
      { text: 'Exentas', bold: true, alignment: 'right', fillColor: COLOR_NEGRO, color: 'white', margin: [2, 4, 2, 4] },
      { text: 'IVA 5%', bold: true, alignment: 'right', fillColor: COLOR_NEGRO, color: 'white', margin: [2, 4, 2, 4] },
      { text: 'IVA 10%', bold: true, alignment: 'right', fillColor: COLOR_NEGRO, color: 'white', margin: [2, 4, 2, 4] }
    ];

    const items = Array.isArray(kudeData?.items) ? kudeData.items : [];

    if (items.length === 0) {
      return [
        encabezado,
        [
          { text: '001', alignment: 'center', margin: [2, 3, 2, 3] },
          { text: 'Servicios Profesionales / Facturación Electrónica', margin: [2, 3, 2, 3] },
          { text: '1', alignment: 'center', margin: [2, 3, 2, 3] },
          { text: this.formatearNumero(totales.totalGeneral), alignment: 'right', margin: [2, 3, 2, 3] },
          { text: this.formatearNumero(totales.subtotalExento), alignment: 'right', margin: [2, 3, 2, 3] },
          { text: this.formatearNumero(totales.subtotal5), alignment: 'right', margin: [2, 3, 2, 3] },
          { text: this.formatearNumero(totales.subtotal10), alignment: 'right', margin: [2, 3, 2, 3] }
        ]
      ];
    }

    const filas = items.map((item: any, index: number) => {
      const codigo = String(item.codigo || item.dCodInt || String(index + 1).padStart(3, '0'));
      const descripcion = String(item.descripcion || item.dDesProSer || 'Servicio / Producto');
      const cantidad = Number(item.cantidad ?? item.dCantProSer ?? 1);
      const precioUnitario = Number(item.precioUnitario ?? item.dPUniProSer ?? 0);
      const totalItem = Number(item.total ?? item.dTotOpeItem ?? cantidad * precioUnitario);
      const tasaIva = Number(item.tasaIva ?? item.dTasaIVA ?? 10);

      const exentas = item.exentas !== undefined ? Number(item.exentas) : tasaIva === 0 ? totalItem : 0;
      const iva5 = item.iva5 !== undefined ? Number(item.iva5) : tasaIva === 5 ? totalItem : 0;
      const iva10 = item.iva10 !== undefined ? Number(item.iva10) : tasaIva === 10 ? totalItem : 0;

      const bgFila = index % 2 === 1 ? COLOR_FONDO_MUY_CLARO : undefined;

      return [
        { text: codigo, alignment: 'center', fillColor: bgFila, margin: [2, 3, 2, 3] },
        { text: descripcion, fillColor: bgFila, margin: [2, 3, 2, 3] },
        { text: String(cantidad), alignment: 'center', fillColor: bgFila, margin: [2, 3, 2, 3] },
        { text: this.formatearNumero(precioUnitario), alignment: 'right', fillColor: bgFila, margin: [2, 3, 2, 3] },
        { text: this.formatearNumero(exentas), alignment: 'right', fillColor: bgFila, margin: [2, 3, 2, 3] },
        { text: this.formatearNumero(iva5), alignment: 'right', fillColor: bgFila, margin: [2, 3, 2, 3] },
        { text: this.formatearNumero(iva10), alignment: 'right', fillColor: bgFila, margin: [2, 3, 2, 3] }
      ];
    });

    return [encabezado, ...filas];
  }

  /**
   * Obtiene un PDF previamente generado desde el cache por su CDC
   */
  public static obtenerDeCache(cdc: string): Buffer | undefined {
    const item = pdfCache.get(cdc);
    return item?.buffer;
  }

  /**
   * Guarda un PDF en el cache en memoria
   */
  public static guardarEnCache(cdc: string, buffer: Buffer): void {
    pdfCache.set(cdc, {
      buffer,
      timestamp: Date.now()
    });
  }

  /**
   * Genera el documento gráfico KUDE en formato PDF usando pdfmake a partir de kudeData
   * @param kudeData Datos estructurados del Documento Electrónico y SIFEN
   */
  public static async generarKudePdf(kudeData: any): Promise<{ buffer: Buffer; base64: string; downloadUrl: string }> {
    const cdc = kudeData?.cdc || '00000000000000000000000000000000000000000000';
    const cdcFormateado = this.formatearCdc(cdc);
    const numeroProtocolo =
      kudeData?.datosAprobacion?.numeroProtocolo ||
      kudeData?.sifen?.numeroProtocolo ||
      kudeData?.dProtAut ||
      '-';

    const fechaEmisionRaw = kudeData?.fechaEmision || new Date().toISOString();
    const fechaAprobacionRaw =
      kudeData?.datosAprobacion?.fechaAutorizacion ||
      kudeData?.sifen?.fechaAutorizacion ||
      fechaEmisionRaw;

    const fechaEmisionFormateada = this.formatearFechaHoraPy(fechaEmisionRaw);
    const fechaAprobacionFormateada = this.formatearFechaHoraPy(fechaAprobacionRaw);

    const estadoAprobacion =
      kudeData?.datosAprobacion?.estado ||
      kudeData?.sifen?.estado ||
      'Aprobado';

    let rawQrUrl = String(kudeData?.qr?.url || '');
    if (!rawQrUrl || rawQrUrl.trim() === '') {
      const dFeEmiHex = Buffer.from(new Date().toISOString(), 'utf8').toString('hex');
      rawQrUrl = `https://ekuatia.set.gov.py/consultas-test/qr?nVersion=150&Id=${cdc}&dFeEmiDE=${dFeEmiHex}&dRucRec=${kudeData?.receptor?.ruc || '44444401-7'}&dTotGralOpe=${kudeData?.totales?.totalGeneral || 100000}&dTotIVA=${kudeData?.totales?.totalIva || 9091}&cItems=1&DigestValue=abc1234567890&IdCSC=0001`;
    }

    // Eliminación estricta de 'undefined' antes de pasarle la URL a pdfmake
    const qrUrlLimpia = rawQrUrl.replace(/undefined/g, '0001').replace(/null/g, '0001');
    const portalConsultaVisible = qrUrlLimpia.includes('consultas-test')
      ? 'https://ekuatia.set.gov.py/consultas-test'
      : 'https://ekuatia.set.gov.py/consultas';

    if (kudeData?.qr) {
      kudeData.qr.url = qrUrlLimpia;
    }

    const emisor = kudeData?.emisor || {
      ruc: '80069999-1',
      razonSocial: 'EMPRESA DEMO S.A.',
      nombreFantasia: '',
      direccion: 'Avda. Mariscal López 1234',
      telefono: '021-123456',
      correo: 'facturacion@empresa.com.py'
    };

    const receptor = kudeData?.receptor || {
      ruc: '44444401-7',
      razonSocial: 'CLIENTE PRUEBA S.A.',
      direccion: 'Calle Palma 456',
      telefono: '021-654321'
    };

    const totales = kudeData?.totales || {
      subtotalExento: 0,
      subtotal5: 0,
      subtotal10: 100000,
      totalIva5: 0,
      totalIva10: 9091,
      totalIva: 9091,
      totalGeneral: 100000,
      totalEnLetras: 'CIEN MIL GUARANIES'
    };

    const timbradoNumero = kudeData?.timbradoNumero || '12567890';
    const timbradoFecha = this.formatearFechaSimple(kudeData?.timbradoFecha);
    const establecimiento = kudeData?.establecimiento || '001';
    const puntoExpedicion = kudeData?.puntoExpedicion || '001';
    const numeroDocumento = kudeData?.numeroDocumento || '0000001';
    const tipoDocumento = kudeData?.tipoDocumento || 'Factura Electrónica';
    const condicionVenta = kudeData?.condicionVenta || 'Contado';
    const moneda = kudeData?.moneda || 'PYG';

    // Evitar repetir el nombre de fantasía si es igual a la razón social
    const razonSocialLimpia = String(emisor.razonSocial || '').trim();
    const nombreFantasiaLimpio = String(emisor.nombreFantasia || '').trim();
    const mostrarFantasia =
      nombreFantasiaLimpio.length > 0 &&
      nombreFantasiaLimpio.toLowerCase() !== razonSocialLimpia.toLowerCase();

    const bloqueEmisorStack: any[] = [];

    if (typeof emisor.logoBase64 === 'string' && emisor.logoBase64.startsWith('data:image/')) {
      bloqueEmisorStack.push({
        image: emisor.logoBase64,
        fit: [110, 42],
        margin: [0, 0, 0, 5]
      });
    }

    bloqueEmisorStack.push({
      text: razonSocialLimpia,
      fontSize: 12.5,
      bold: true,
      color: COLOR_NEGRO
    });

    if (mostrarFantasia) {
      bloqueEmisorStack.push({
        text: nombreFantasiaLimpio,
        fontSize: 9,
        italics: true,
        color: COLOR_GRIS_TEXTO,
        margin: [0, 1, 0, 3]
      });
    }

    bloqueEmisorStack.push(
      { text: `RUC: ${emisor.ruc}`, bold: true, fontSize: 9, color: COLOR_NEGRO, margin: [0, 3, 0, 1] },
      { text: `Dirección: ${emisor.direccion || '-'}`, color: COLOR_TEXTO, margin: [0, 1, 0, 1] },
      { text: `Tel: ${emisor.telefono || '-'} | E-mail: ${emisor.correo || '-'}`, color: COLOR_TEXTO }
    );

    if (emisor.actividadEconomica) {
      bloqueEmisorStack.push({
        text: `Actividad Económica: ${emisor.actividadEconomica}`,
        fontSize: 7.5,
        color: COLOR_GRIS_TEXTO,
        margin: [0, 2, 0, 0]
      });
    }

    const bloqueRecuadroKude: any[] = [
      { text: 'KUATIAHENDAHÁPE (KUDE)', fontSize: 9, bold: true, alignment: 'center', color: COLOR_NEGRO },
      { text: 'REPRESENTACIÓN GRÁFICA DE DOCUMENTO ELECTRÓNICO', fontSize: 6.5, alignment: 'center', color: COLOR_GRIS_SUAVE, margin: [0, 1, 0, 3] },
      { text: tipoDocumento.toUpperCase(), fontSize: 10.5, bold: true, alignment: 'center', color: COLOR_ROJO },
      { text: `Timbrado Nº: ${timbradoNumero}`, bold: true, alignment: 'center', fontSize: 9, color: COLOR_NEGRO, margin: [0, 2, 0, 1] }
    ];

    if (timbradoFecha) {
      bloqueRecuadroKude.push({
        text: `Inicio de Vigencia: ${timbradoFecha}`,
        fontSize: 7.5,
        alignment: 'center',
        color: COLOR_GRIS_TEXTO,
        margin: [0, 0, 0, 1]
      });
    }

    bloqueRecuadroKude.push(
      { text: `Nº: ${establecimiento}-${puntoExpedicion}-${numeroDocumento}`, fontSize: 10, bold: true, alignment: 'center', color: COLOR_NEGRO },
      { text: `Fecha de Emisión: ${fechaEmisionFormateada}`, fontSize: 7.5, alignment: 'center', color: COLOR_GRIS_TEXTO, margin: [0, 2, 0, 0] }
    );

    try {
      // Configuración de fuentes PostScript nativas (sin dependencias externas de archivos .ttf)
      const fonts = {
        Helvetica: {
          normal: 'Helvetica',
          bold: 'Helvetica-Bold',
          italics: 'Helvetica-Oblique',
          bolditalics: 'Helvetica-BoldOblique'
        }
      };

      const printer = new PdfPrinter(fonts);

      const docDefinition: any = {
        pageSize: 'A4',
        pageMargins: [35, 30, 35, 30],
        defaultStyle: {
          font: 'Helvetica',
          fontSize: 8.5,
          color: COLOR_TEXTO
        },
        content: [
          // 1. Encabezado principal: Emisor a la izquierda y Recuadro KUDE/Factura a la derecha
          {
            columns: [
              {
                width: '*',
                stack: bloqueEmisorStack
              },
              {
                width: 215,
                table: {
                  widths: ['*'],
                  body: [
                    [
                      {
                        stack: bloqueRecuadroKude,
                        fillColor: COLOR_FONDO_MUY_CLARO,
                        margin: [5, 5, 5, 5]
                      }
                    ]
                  ]
                },
                layout: {
                  hLineWidth: (i: number) => (i === 0 ? 2 : 0.8),
                  vLineWidth: () => 0.8,
                  hLineColor: (i: number) => (i === 0 ? COLOR_ROJO : COLOR_BORDE),
                  vLineColor: () => COLOR_BORDE
                }
              }
            ],
            columnGap: 10,
            margin: [0, 0, 0, 12]
          },

          // 2. Banner de Autorización SIFEN y CDC (gris claro con acento rojo y negro)
          {
            table: {
              widths: ['*'],
              body: [
                [
                  {
                    stack: [
                      {
                        columns: [
                          { text: `CDC: ${cdcFormateado}`, bold: true, fontSize: 8, color: COLOR_NEGRO },
                          { text: `Protocolo SIFEN: ${numeroProtocolo}`, bold: true, fontSize: 8.5, alignment: 'right', color: COLOR_ROJO }
                        ]
                      },
                      {
                        columns: [
                          { text: `Estado: ${estadoAprobacion}`, bold: true, fontSize: 7.5, color: COLOR_NEGRO },
                          { text: `Fecha Autorización: ${fechaAprobacionFormateada}`, fontSize: 7.5, alignment: 'right', color: COLOR_GRIS_TEXTO }
                        ],
                        margin: [0, 2, 0, 0]
                      }
                    ],
                    fillColor: COLOR_FONDO_CLARO,
                    margin: [6, 4, 6, 4]
                  }
                ]
              ]
            },
            layout: {
              hLineWidth: () => 0.8,
              vLineWidth: (i: number) => (i === 0 ? 3 : 0.8),
              hLineColor: () => COLOR_BORDE,
              vLineColor: (i: number) => (i === 0 ? COLOR_ROJO : COLOR_BORDE)
            },
            margin: [0, 0, 0, 10]
          },

          // 3. Cuadro de datos del Receptor
          {
            table: {
              widths: ['*'],
              body: [
                [
                  {
                    columns: [
                      {
                        width: '*',
                        stack: [
                          { text: `Razón Social: ${receptor.razonSocial}`, bold: true, color: COLOR_NEGRO },
                          { text: `RUC / Documento: ${receptor.ruc}`, margin: [0, 2, 0, 0] },
                          { text: `Dirección: ${receptor.direccion || '-'}`, margin: [0, 2, 0, 0] }
                        ]
                      },
                      {
                        width: 170,
                        stack: [
                          { text: `Condición de Venta: ${condicionVenta}`, bold: true, color: COLOR_NEGRO },
                          { text: `Moneda: ${moneda}`, margin: [0, 2, 0, 0] },
                          { text: `Teléfono: ${receptor.telefono || '-'}`, margin: [0, 2, 0, 0] }
                        ]
                      }
                    ],
                    fillColor: COLOR_FONDO_MUY_CLARO,
                    margin: [6, 5, 6, 5]
                  }
                ]
              ]
            },
            layout: {
              hLineWidth: () => 0.8,
              vLineWidth: () => 0.8,
              hLineColor: () => COLOR_BORDE,
              vLineColor: () => COLOR_BORDE
            },
            margin: [0, 0, 0, 10]
          },

          // 4. Tabla de Ítems / Productos dinámica (columna Cód. ensanchada a 56)
          {
            table: {
              headerRows: 1,
              widths: [56, '*', 30, 56, 46, 46, 56],
              body: this.construirFilasItems(kudeData, totales)
            },
            layout: {
              hLineWidth: (i: number) => (i === 1 ? 1.5 : 0.5),
              vLineWidth: () => 0.5,
              hLineColor: (i: number) => (i === 1 ? COLOR_ROJO : COLOR_BORDE),
              vLineColor: () => COLOR_BORDE
            },
            margin: [0, 0, 0, 12]
          },

          // 5. Totales y Liquidación del IVA
          {
            columns: [
              {
                width: '*',
                stack: [
                  { text: 'TOTAL EN LETRAS:', fontSize: 7.5, bold: true, color: COLOR_GRIS_TEXTO },
                  { text: totales.totalEnLetras || 'CERO GUARANIES', fontSize: 8.5, bold: true, color: COLOR_NEGRO, margin: [0, 1, 0, 8] },
                  {
                    table: {
                      widths: ['*', '*', '*'],
                      body: [
                        [
                          { text: 'Liquidación del IVA', colSpan: 3, bold: true, alignment: 'center', fillColor: COLOR_FONDO_MEDIO, color: COLOR_NEGRO, fontSize: 7.5, margin: [2, 3, 2, 3] },
                          {}, {}
                        ],
                        [
                          { text: `IVA 5%: ${this.formatearNumero(totales.totalIva5)} Gs.`, fontSize: 7.5, margin: [2, 4, 2, 4] },
                          { text: `IVA 10%: ${this.formatearNumero(totales.totalIva10)} Gs.`, fontSize: 7.5, margin: [2, 4, 2, 4] },
                          { text: `Total IVA: ${this.formatearNumero(totales.totalIva)} Gs.`, fontSize: 7.5, bold: true, color: COLOR_NEGRO, margin: [2, 4, 2, 4] }
                        ]
                      ]
                    },
                    layout: {
                      hLineWidth: () => 0.5,
                      vLineWidth: () => 0.5,
                      hLineColor: () => COLOR_BORDE,
                      vLineColor: () => COLOR_BORDE
                    }
                  }
                ]
              },
              {
                width: 215,
                table: {
                  widths: ['*', 80],
                  body: [
                    [{ text: 'Subtotal Exento:', fontSize: 7.5, margin: [3, 2, 3, 2] }, { text: `${this.formatearNumero(totales.subtotalExento)} Gs.`, alignment: 'right', fontSize: 7.5, margin: [3, 2, 3, 2] }],
                    [{ text: 'Subtotal 5%:', fontSize: 7.5, margin: [3, 2, 3, 2] }, { text: `${this.formatearNumero(totales.subtotal5)} Gs.`, alignment: 'right', fontSize: 7.5, margin: [3, 2, 3, 2] }],
                    [{ text: 'Subtotal 10%:', fontSize: 7.5, margin: [3, 2, 3, 2] }, { text: `${this.formatearNumero(totales.subtotal10)} Gs.`, alignment: 'right', fontSize: 7.5, margin: [3, 2, 3, 2] }],
                    [
                      { text: 'TOTAL GENERAL:', bold: true, fontSize: 9, fillColor: COLOR_ROJO, color: 'white', margin: [3, 4, 3, 4] },
                      { text: `${this.formatearNumero(totales.totalGeneral)} Gs.`, bold: true, fontSize: 9, alignment: 'right', fillColor: COLOR_ROJO, color: 'white', margin: [3, 4, 3, 4] }
                    ]
                  ]
                },
                layout: {
                  hLineWidth: () => 0.5,
                  vLineWidth: () => 0.5,
                  hLineColor: () => COLOR_BORDE,
                  vLineColor: () => COLOR_BORDE
                }
              }
            ],
            columnGap: 12,
            margin: [0, 0, 0, 15]
          },

          // 6. Código QR oficial y Leyenda Legal SIFEN
          {
            columns: [
              {
                width: 155,
                qr: qrUrlLimpia,
                fit: 145,
                eccLevel: 'L',
                alignment: 'center',
                margin: [0, 5, 0, 5]
              },
              {
                width: '*',
                stack: [
                  { text: 'CONSULTA DE VALIDEZ DE ESTE DOCUMENTO ELECTRÓNICO', fontSize: 8.5, bold: true, color: COLOR_NEGRO },
                  {
                    text: 'Escanee el código QR o consulte la validez en el portal oficial de la DNIT ingresando el CDC:',
                    fontSize: 7.5,
                    color: COLOR_GRIS_TEXTO,
                    margin: [0, 3, 0, 4]
                  },
                  {
                    text: portalConsultaVisible,
                    link: qrUrlLimpia,
                    fontSize: 8,
                    bold: true,
                    color: COLOR_ROJO,
                    decoration: 'underline',
                    margin: [0, 0, 0, 4]
                  },
                  {
                    text: `CDC: ${cdcFormateado}`,
                    fontSize: 7.5,
                    bold: true,
                    color: COLOR_NEGRO,
                    margin: [0, 0, 0, 6]
                  },
                  {
                    text: 'Este documento es una Representación Gráfica (KUDE) de un Documento Electrónico (DE) emitido conforme a las normativas de la Dirección Nacional de Ingresos Tributarios (DNIT) de la República del Paraguay.',
                    fontSize: 6.8,
                    italics: true,
                    color: COLOR_GRIS_SUAVE
                  }
                ],
                margin: [10, 12, 0, 0]
              }
            ],
            margin: [0, 5, 0, 0]
          }
        ]
      };

      const pdfDoc = printer.createPdfKitDocument(docDefinition);
      const chunks: Buffer[] = [];

      const buffer = await new Promise<Buffer>((resolve, reject) => {
        pdfDoc.on('data', (chunk: Buffer) => chunks.push(chunk));
        pdfDoc.on('end', () => resolve(Buffer.concat(chunks)));
        pdfDoc.on('error', (err: any) => reject(err));
        pdfDoc.end();
      });

      this.guardarEnCache(cdc, buffer);

      const base64 = buffer.toString('base64');
      const downloadUrl = `/api/sifen/descargar-kude/${cdc}`;

      return {
        buffer,
        base64,
        downloadUrl
      };
    } catch (error: any) {
      console.error('❌ Error generando PDF con pdfmake, generando PDF fallback estructurado:', error?.message || error);
      const fallbackBuffer = this.generarPdfFallback(cdc, numeroProtocolo, qrUrlLimpia, totales.totalGeneral);
      this.guardarEnCache(cdc, fallbackBuffer);
      return {
        buffer: fallbackBuffer,
        base64: fallbackBuffer.toString('base64'),
        downloadUrl: `/api/sifen/descargar-kude/${cdc}`
      };
    }
  }

  /**
   * Generador de contingencia de PDF válido en bytes nativos si pdfmake encuentra alguna excepción
   */
  private static generarPdfFallback(cdc: string, protocolo: string, qrUrl: string, total: number): Buffer {
    const streamContent = `BT
/F1 14 Tf
50 750 Td
(KUATIAHENDAHAPE - KUDE SIFEN) Tj
/F1 10 Tf
0 -30 Td
(CDC: ${cdc}) Tj
0 -20 Td
(Protocolo SIFEN: ${protocolo}) Tj
0 -20 Td
(Estado: Aprobado) Tj
0 -20 Td
(Total: ${Number(total).toLocaleString('es-PY')} Gs.) Tj
0 -30 Td
(URL QR: ${qrUrl}) Tj
ET`;

    const streamLength = Buffer.byteLength(streamContent, 'utf8');

    const pdfRaw = `%PDF-1.4
1 0 obj
<< /Type /Catalog /Pages 2 0 R >>
endobj
2 0 obj
<< /Type /Pages /Kids [3 0 R] /Count 1 >>
endobj
3 0 obj
<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>
endobj
4 0 obj
<< /Length ${streamLength} >>
stream
${streamContent}
endstream
endobj
5 0 obj
<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>
endobj
xref
0 6
0000000000 65535 f 
0000000009 00000 n 
0000000058 00000 n 
0000000115 00000 n 
0000000244 00000 n 
0000000350 00000 n 
trailer
<< /Size 6 /Root 1 0 R >>
startxref
432
%%EOF`;

    return Buffer.from(pdfRaw, 'utf8');
  }
}

export default KudePdfService;
