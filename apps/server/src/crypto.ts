import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * 本地密文存储：AES-256-GCM。
 * 密钥来源优先级：环境变量 AGENTWEAVE_SECRET → 数据目录下自动生成的 .secret.key 文件 → 内存随机（测试）。
 */
export class SecretBox {
  private readonly key: Buffer;

  constructor(key: Buffer) {
    if (key.length !== 32) throw new Error('SecretBox key must be 32 bytes');
    this.key = key;
  }

  static fromPassphrase(passphrase: string): SecretBox {
    return new SecretBox(crypto.createHash('sha256').update(passphrase).digest());
  }

  static random(): SecretBox {
    return new SecretBox(crypto.randomBytes(32));
  }

  static fromKeyFile(file: string): SecretBox {
    if (fs.existsSync(file)) {
      const hex = fs.readFileSync(file, 'utf8').trim();
      if (/^[0-9a-f]{64}$/i.test(hex)) return new SecretBox(Buffer.from(hex, 'hex'));
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const key = crypto.randomBytes(32);
    fs.writeFileSync(file, key.toString('hex'), { encoding: 'utf8', mode: 0o600 });
    return new SecretBox(key);
  }

  encrypt(plain: string): string {
    if (!plain) return '';
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.key, iv);
    const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `v1:${iv.toString('base64')}:${tag.toString('base64')}:${enc.toString('base64')}`;
  }

  decrypt(payload: string): string {
    if (!payload) return '';
    const [ver, ivB64, tagB64, dataB64] = payload.split(':');
    if (ver !== 'v1' || !ivB64 || !tagB64 || dataB64 === undefined) return '';
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', this.key, Buffer.from(ivB64, 'base64'));
      decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
      return Buffer.concat([decipher.update(Buffer.from(dataB64, 'base64')), decipher.final()]).toString('utf8');
    } catch {
      return '';
    }
  }
}

/** API Key 脱敏掩码，如 sk-****1234 */
export function maskSecret(secret: string): string {
  if (!secret) return '';
  if (secret.length <= 8) return '****';
  return `${secret.slice(0, 3)}****${secret.slice(-4)}`;
}

/** 从任意文本中抹除已知密钥（防止写入日志或快照） */
export function redactSecrets(text: string, secrets: string[]): string {
  let out = text;
  for (const s of secrets) {
    if (s && s.length >= 4) out = out.split(s).join('****');
  }
  return out;
}
