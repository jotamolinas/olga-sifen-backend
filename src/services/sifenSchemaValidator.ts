import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const BASE_URLS = [
  'https://ekuatia.set.gov.py/sifen/xsd/',
  'http://ekuatia.set.gov.py/sifen/xsd/'
];

const XSD_DIR = join(process.cwd(), 'src', 'sifen-xsd');

const SCHEMA_ROOTS = {
  siRecepDE: 'siRecepDE_v150.xsd',
  wsRecepDE: 'WS_SiRecepDE_v150.xsd'
} as const;

export type SifenSchemaKey = keyof typeof SCHEMA_ROOTS;

export interface XsdError {
  message: string;
  line: number | null;
  column: number | null;
  path: string | null;
}

export interface ValidationResult {
  valid: boolean;
  errors: XsdError[];
}

let libxmlModulePromise: Promise<any> | null = null;
let providerRegistered = false;
const validatorCache = new Map<SifenSchemaKey, any>();

function loadLibxml() {
  if (!libxmlModulePromise) {
    libxmlModulePromise = import('libxml2-wasm');
  }
  return libxmlModulePromise;
}

async function ensureProviderRegistered(): Promise<void> {
  if (providerRegistered) return;
  if (!existsSync(XSD_DIR)) {
    throw new Error(`No existe la carpeta de esquemas XSD en: ${XSD_DIR}`);
  }

  const { XmlBufferInputProvider, xmlRegisterInputProvider } = await loadLibxml();
  const buffers: Record<string, Buffer> = {};
  for (const name of readdirSync(XSD_DIR)) {
    if (!name.endsWith('.xsd')) continue;
    const bytes = readFileSync(join(XSD_DIR, name));
    buffers[name] = bytes;
    for (const base of BASE_URLS) {
      buffers[`${base}${name}`] = bytes;
    }
  }
  xmlRegisterInputProvider(new XmlBufferInputProvider(buffers));
  providerRegistered = true;
}

async function getValidator(schema: SifenSchemaKey) {
  await ensureProviderRegistered();
  const cached = validatorCache.get(schema);
  if (cached) return cached;

  const { XmlDocument, XsdValidator } = await loadLibxml();
  const rootFile = SCHEMA_ROOTS[schema];
  const rootPath = join(XSD_DIR, rootFile);
  if (!existsSync(rootPath)) {
    throw new Error(`Falta el archivo XSD raíz: ${rootPath}`);
  }

  const rootBytes = readFileSync(rootPath);
  const schemaDoc = XmlDocument.fromBuffer(rootBytes, {
    url: `${BASE_URLS[0]}${rootFile}`
  });
  try {
    const validator = XsdValidator.fromDoc(schemaDoc);
    validatorCache.set(schema, validator);
    return validator;
  } finally {
    schemaDoc.dispose();
  }
}

function toXsdErrors(error: unknown): XsdError[] {
  if (error && typeof error === 'object' && 'details' in error) {
    const details = (error as { details?: unknown }).details;
    if (Array.isArray(details) && details.length > 0) {
      return details.map((detail: any) => ({
        message: String(detail?.message ?? '').trim(),
        line: detail?.line || null,
        column: detail?.col || null,
        path: detail?.xpath ?? null
      }));
    }
  }
  return [
    {
      message: (error instanceof Error ? error.message : String(error)).trim(),
      line: null,
      column: null,
      path: null
    }
  ];
}

export async function validateSifenXml(
  xml: string,
  schema: SifenSchemaKey
): Promise<ValidationResult> {
  const { XmlDocument } = await loadLibxml();
  let doc: any;
  try {
    doc = XmlDocument.fromString(xml);
  } catch (error) {
    return { valid: false, errors: toXsdErrors(error) };
  }

  try {
    const validator = await getValidator(schema);
    validator.validate(doc);
    return { valid: true, errors: [] };
  } catch (error) {
    return { valid: false, errors: toXsdErrors(error) };
  } finally {
    doc?.dispose?.();
  }
}
