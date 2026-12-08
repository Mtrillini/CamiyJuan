// Apps Script que recibe las fotos y videos de la invitación y los guarda en una carpeta de Drive.
// Instrucciones en google-drive/LEEME.md.

// 1) ID de la carpeta de Drive: es lo que sigue a /folders/ en la URL de la carpeta.
const FOLDER_ID = '1UFIXWS8BP8uT1RmC0wbQW-q6f3qxisXl'; // carpeta Camiyjuan
// 2) Una clave inventada, larga. La misma va en api/config.php como drive_secret.
const SECRET = 'CAMBIAR_POR_TU_CLAVE'; // inventá una clave larga y anotala

const ALLOWED = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif',
  'video/mp4', 'video/quicktime', 'video/3gpp', 'video/webm'];
const VIDEOS = ['video/mp4', 'video/quicktime', 'video/3gpp', 'video/webm'];
const MAX_VIDEO = 300 * 1024 * 1024; // 300 MB por video (unos 3 a 5 minutos)
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id';

function doPost(e) {
  try {
    const body = JSON.parse(e.postData.contents);
    // El repo es público: si la clave no se cambió, no aceptamos nada.
    if (SECRET.startsWith('CAMBIAR') || body.secret !== SECRET) return reply({ ok: false, error: 'no autorizado' });
    if (body.action === 'iniciarVideo') return reply(iniciarVideo(body));
    if (body.action === 'parteVideo') return reply(parteVideo(body));
    if (body.action === 'estadoVideo') return reply(estadoVideo(body));

    // Fotos y videos cortos: llegan enteros.
    if (!ALLOWED.includes(body.mimeType)) return reply({ ok: false, error: 'tipo no permitido' });
    const name = limpiar(body.name);
    const blob = Utilities.newBlob(Utilities.base64Decode(body.data), body.mimeType, name);
    const file = DriveApp.getFolderById(FOLDER_ID).createFile(blob);
    file.setDescription('Subida por: ' + String(body.author || '').slice(0, 100));
    return reply({ ok: true, id: file.getId() });
  } catch (err) {
    return reply({ ok: false, error: String(err) });
  }
}

// ---- Videos largos: se suben en partes a una "subida reanudable" de Drive ----

// Abre la subida y devuelve su dirección (queda guardada en el servidor, nunca en el celular).
function iniciarVideo(b) {
  const size = Number(b.size);
  if (!VIDEOS.includes(b.mimeType)) return { ok: false, error: 'tipo no permitido' };
  if (!(size > 0 && size <= MAX_VIDEO)) return { ok: false, error: 'tamaño no permitido' };
  const r = UrlFetchApp.fetch(UPLOAD, {
    method: 'post',
    contentType: 'application/json; charset=UTF-8',
    headers: {
      Authorization: 'Bearer ' + ScriptApp.getOAuthToken(),
      'X-Upload-Content-Type': b.mimeType,
      'X-Upload-Content-Length': String(size),
    },
    payload: JSON.stringify({ name: limpiar(b.name), parents: [FOLDER_ID], description: 'Subida por: ' + String(b.author || '').slice(0, 100) }),
    muteHttpExceptions: true,
  });
  const url = r.getHeaders()['Location'] || r.getHeaders()['location'];
  if (r.getResponseCode() !== 200 || !url) return { ok: false, error: 'Drive no abrió la subida (' + r.getResponseCode() + ')' };
  return { ok: true, url: url };
}

// Manda una parte. Devuelve cuánto ya tiene Drive (next) o, si terminó, el id del archivo.
function parteVideo(b) {
  if (!esSubidaDeDrive(b.url)) return { ok: false, error: 'subida inválida' };
  const bytes = Utilities.base64Decode(b.data);
  const start = Number(b.start), total = Number(b.total), end = start + bytes.length - 1;
  const r = UrlFetchApp.fetch(b.url, {
    method: 'put',
    contentType: 'application/octet-stream',
    headers: { 'Content-Range': 'bytes ' + start + '-' + end + '/' + total },
    payload: bytes,
    muteHttpExceptions: true,
    followRedirects: false, // Drive responde 308 = "seguí mandando", no es una redirección
  });
  return resultado(r);
}

// Pregunta a Drive hasta dónde recibió (para seguir después de un corte).
function estadoVideo(b) {
  if (!esSubidaDeDrive(b.url)) return { ok: false, error: 'subida inválida' };
  const r = UrlFetchApp.fetch(b.url, {
    method: 'put',
    headers: { 'Content-Range': 'bytes */' + Number(b.total) },
    muteHttpExceptions: true,
    followRedirects: false,
  });
  return resultado(r);
}

function resultado(r) {
  const code = r.getResponseCode();
  if (code === 200 || code === 201) {
    const id = JSON.parse(r.getContentText() || '{}').id;
    return { ok: true, done: true, id: id };
  }
  if (code === 308) {
    const range = r.getHeaders()['Range'] || r.getHeaders()['range']; // "bytes=0-8388607"
    const next = range ? Number(String(range).split('-')[1]) + 1 : 0; // sin Range = todavía no recibió nada
    return { ok: true, done: false, next: next };
  }
  return { ok: false, error: 'Drive respondió ' + code + ': ' + r.getContentText().slice(0, 200) };
}

const esSubidaDeDrive = url => /^https:\/\/www\.googleapis\.com\/upload\/drive\/v3\/files\?/.test(String(url || ''));
const limpiar = n => String(n).replace(/[^\w.\-]/g, '_').slice(0, 100);

function reply(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

// Después de pegar el código: elegí "autorizar" arriba y tocá Ejecutar una vez.
// Google pide permiso para "conectarse a un servicio externo" (lo usa para subir videos largos a Drive).
function autorizar() {
  UrlFetchApp.fetch('https://www.googleapis.com/discovery/v1/apis?name=drive', { muteHttpExceptions: true });
  DriveApp.getFolderById(FOLDER_ID).getName();
}

// Prueba la subida en partes sin celular: elegí "probarVideoLargo" y tocá Ejecutar.
// En el registro tiene que decir "OK" y aparece "prueba-partes.bin" en la carpeta (después borralo).
function probarVideoLargo() {
  const datos = Utilities.newBlob('x'.repeat(700 * 1024)).getBytes(); // 700 KB
  const ini = iniciarVideo({ mimeType: 'video/mp4', size: datos.length, name: 'prueba-partes.bin', author: 'prueba' });
  if (!ini.ok) throw new Error(ini.error);
  const corte = 512 * 1024; // las partes tienen que ser múltiplos de 256 KB (menos la última)
  const r1 = parteVideo({ url: ini.url, start: 0, total: datos.length, data: Utilities.base64Encode(datos.slice(0, corte)) });
  const r2 = parteVideo({ url: ini.url, start: corte, total: datos.length, data: Utilities.base64Encode(datos.slice(corte)) });
  console.log(JSON.stringify(r1), JSON.stringify(r2));
  console.log(r1.ok && r1.next === corte && r2.done ? 'OK: la subida en partes funciona' : 'FALLÓ: mandame una captura de este registro');
}

// Para probar: elegí "probar" arriba y tocá Ejecutar. Tiene que aparecer
// un archivo "prueba-invitacion.txt" en la carpeta Camiyjuan (después lo podés borrar).
function probar() {
  DriveApp.getFolderById(FOLDER_ID).createFile('prueba-invitacion.txt', 'Funciona 🎉');
}
