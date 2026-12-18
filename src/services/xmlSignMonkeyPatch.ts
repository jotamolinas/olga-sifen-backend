import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { execFileSync } from 'child_process';

let isPatchApplied = false;

export interface PemCertData {
  keyContent: string;
  certB64: string;
  certFullPem: string;
  keyPath?: string;
  certPath?: string;
}

const pemCacheByKey = new Map<string, PemCertData>();

function cacheKeyFor(p12Path: string, password: string): string {
  return crypto.createHash('sha256').update(`${p12Path}::${password}`).digest('hex');
}

export function obtenerArchivosPem(): PemCertData | null {
  const envKey = process.env.CERT_KEY_PATH ? path.resolve(process.env.CERT_KEY_PATH) : '';
  const envCert = process.env.CERT_PEM_PATH ? path.resolve(process.env.CERT_PEM_PATH) : '';
  if (!envKey || !envCert || !fs.existsSync(envKey) || !fs.existsSync(envCert)) {
    return null;
  }
  const keyContent = fs.readFileSync(envKey, 'utf8');
  const certFullPem = fs.readFileSync(envCert, 'utf8');
  const certB64 = certFullPem
    .replace(/-----BEGIN CERTIFICATE-----/g, '')
    .replace(/-----END CERTIFICATE-----/g, '')
    .replace(/\r?\n|\r/g, '')
    .trim();

  return { keyContent, certB64, certFullPem, keyPath: envKey, certPath: envCert };
}

export function extraerPemDesdeP12(p12Path: string, password = ''): PemCertData | null {
  if (!p12Path || !fs.existsSync(p12Path)) {
    return null;
  }
  const cacheKey = cacheKeyFor(p12Path, password);
  const cached = pemCacheByKey.get(cacheKey);
  if (cached) return cached;

  const argsBase = ['pkcs12', '-in', p12Path, '-passin', `pass:${password}`];
  for (const extraArgs of [
    ['-nocerts', '-nodes', '-legacy'],
    ['-nocerts', '-nodes']
  ]) {
    try {
      const keyPem = execFileSync('openssl', [...argsBase, ...extraArgs], {
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'ignore']
      });
      const certArgs = extraArgs.includes('-legacy')
        ? ['-clcerts', '-nokeys', '-legacy']
        : ['-clcerts', '-nokeys'];
      const certPem = execFileSync('openssl', [...argsBase, ...certArgs], {
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'ignore']
      });
      const matchCert = certPem.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/);
      const certFull = matchCert ? matchCert[0] : certPem;
      const certB64 = certFull
        .replace(/-----BEGIN CERTIFICATE-----/g, '')
        .replace(/-----END CERTIFICATE-----/g, '')
        .replace(/\r?\n|\r/g, '')
        .trim();

      if (keyPem.includes('PRIVATE KEY') && certFull.includes('CERTIFICATE')) {
        const data: PemCertData = {
          keyContent: keyPem,
          certB64,
          certFullPem: certFull,
          keyPath: p12Path,
          certPath: p12Path
        };
        pemCacheByKey.set(cacheKey, data);
        return data;
      }
    } catch (_) {}
  }
  return null;
}

export function inicializarMonkeyPatchXmlSign(): void {
  if (isPatchApplied) return;

  try {
    let xmlsignDir = '';
    try {
      xmlsignDir = path.dirname(require.resolve('facturacionelectronicapy-xmlsign'));
    } catch (_) {
      xmlsignDir = path.resolve(process.cwd(), 'node_modules', 'facturacionelectronicapy-xmlsign', 'dist');
    }

    try {
      const xmlDsigNodeMod = require(path.join(xmlsignDir, 'XMLDsigNode'));
      const inst = xmlDsigNodeMod?.default || xmlDsigNodeMod;
      const proto = inst?.constructor?.prototype;

      for (const target of [inst, proto].filter(Boolean)) {
        target.openCertificate = function (file: string, password = '') {
          this._passphrase = password;
          const pem = extraerPemDesdeP12(file, password) || obtenerArchivosPem();
          if (pem) {
            this._certificate = pem.certB64;
            this._privateKey = pem.keyContent;
            this.certificate = pem.certB64;
            this.privateKey = pem.keyContent;
          }
        };
        target.openFile = function (file: string, password = '') {
          this.openCertificate(file, password);
        };
        target.getCertificate = function () {
          return this._certificate || this.certificate || obtenerArchivosPem()?.certB64 || '';
        };
        target.getPrivateKey = function () {
          return this._privateKey || this.privateKey || obtenerArchivosPem()?.keyContent || '';
        };
      }
    } catch (_) {}

    try {
      let setApiDir = '';
      try {
        setApiDir = path.dirname(require.resolve('facturacionelectronicapy-setapi'));
      } catch (_) {
        setApiDir = path.resolve(process.cwd(), 'node_modules', 'facturacionelectronicapy-setapi', 'dist');
      }

      const setMod = require(path.join(setApiDir, 'SET'));
      const setInst = setMod?.default || setMod;
      const setProto = setInst?.constructor?.prototype;

      for (const t of [setInst, setProto].filter(Boolean)) {
        const origAbrir = t.abrir;
        t.abrir = function (certificado: any, passphase: any) {
          const pem =
            (typeof certificado === 'string' ? extraerPemDesdeP12(certificado, passphase || '') : null) ||
            obtenerArchivosPem();
          if (pem) {
            this.cert = pem.certFullPem;
            this.key = pem.keyContent;
          }
          if (typeof origAbrir === 'function') {
            try {
              return origAbrir.call(this, certificado, passphase);
            } catch (_) {}
          }
        };
      }
    } catch (_) {}

    isPatchApplied = true;
    console.log('✅ Monkey Patch multi-tenant aplicado (sin certificado autofirmado).');
  } catch (err: any) {
    console.error('⚠️ Error al aplicar Monkey Patch:', err?.message || err);
  }
}

inicializarMonkeyPatchXmlSign();
