const header = new TextEncoder().encode('PasswShare\0v1\0');
const maxBytes = 16 * 1024 * 1024;
const options = { name: 'PBKDF2', hash: 'SHA-256', iterations: 600000 };

async function archiveKey(password, salt, usage) {
  if (!password || password.length > 1024) throw new Error('Enter the backup password.');
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ ...options, salt }, material, { name: 'AES-GCM', length: 256 }, false, [usage]);
}

export async function sealArchive(data, password) {
  const plain = new TextEncoder().encode(JSON.stringify(data));
  if (plain.length > maxBytes) throw new Error('Backup exceeds the file size limit.');
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await archiveKey(password, salt, 'encrypt');
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: header }, key, plain);
  return new Blob([header, salt, iv, ciphertext], { type: 'application/octet-stream' });
}

export async function openArchive(file, password) {
  const offset = header.length;
  if (file.size < offset + 44 || file.size > maxBytes + offset + 44) throw new Error('Invalid backup size.');
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!header.every((b,i) => b === bytes[i])) throw new Error('Unsupported backup file.');
  const key = await archiveKey(password, bytes.slice(offset, offset+16), 'decrypt');
  try {
    const data = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(offset+16,offset+28), additionalData: header },
      key, bytes.subarray(offset+28));
    return JSON.parse(new TextDecoder().decode(data));
  } catch { throw new Error('Wrong backup password or damaged file.'); }
}
