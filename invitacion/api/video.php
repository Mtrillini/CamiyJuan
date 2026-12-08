<?php
declare(strict_types=1);
require __DIR__ . '/db.php';
require __DIR__ . '/drive.php';
guard();
set_time_limit(170);

// Videos largos: el celular los manda en partes de 8 MB y acá se pasan a Drive
// por una "subida reanudable" que abre el Apps Script. La dirección de esa subida
// queda guardada en el servidor; el celular solo conoce un código al azar.
//   accion=iniciar  (nombre, archivo, tipo, tamano)  → { id }
//   accion=parte    (id, inicio, parte=archivo)      → { next } o { done }
//   accion=estado   (id)                             → { next } o { done }

const MAX_VIDEO = 300 * 1024 * 1024;
const PARTE = 8 * 1024 * 1024; // múltiplo de 256 KB, como pide Drive
const TIPOS = ['video/mp4' => 'mp4', 'video/quicktime' => 'mov', 'video/3gpp' => '3gp', 'video/webm' => 'webm'];

if (new DateTimeImmutable('now', new DateTimeZone('America/Argentina/Buenos_Aires')) < new DateTimeImmutable('2026-12-07 00:00', new DateTimeZone('America/Argentina/Buenos_Aires'))) {
    respond(403, ['ok' => false, 'error' => 'Podés subir videos desde el 7 de diciembre.']);
}

$dir = rtrim(config()['uploads_dir'], '/') . '/.videos';
if (!is_dir($dir) && !mkdir($dir, 0755, true)) respond(500, ['ok' => false, 'error' => 'No pudimos preparar la subida.']);
$archivoSesion = fn(string $id) => "$dir/$id.json";
function leerSesion(callable $archivo): array {
    $id = (string)($_POST['id'] ?? '');
    if (!preg_match('/^[a-f0-9]{32}$/', $id) || !is_file($archivo($id))) respond(404, ['ok' => false, 'error' => 'La subida venció. Elegí el video de nuevo.']);
    return [$id, json_decode((string)file_get_contents($archivo($id)), true)];
}
function terminar(string $id, array $s, string $driveId, callable $archivo): never {
    db()->prepare('INSERT INTO fotos (nombre, archivo, original, bytes, drive_id) VALUES (?, ?, ?, ?, ?)')
        ->execute([$s['nombre'], $s['nombre_drive'], $s['original'], $s['total'], $driveId]);
    @unlink($archivo($id));
    respond(200, ['ok' => true, 'done' => true]);
}

$accion = (string)($_POST['accion'] ?? '');

if ($accion === 'iniciar') {
    $nombre = text('nombre', 100, true);
    $tipo = (string)($_POST['tipo'] ?? '');
    $total = (int)($_POST['tamano'] ?? 0);
    if (!isset(TIPOS[$tipo])) respond(422, ['ok' => false, 'error' => 'Ese archivo no es un video que podamos subir.']);
    if ($total <= 0 || $total > MAX_VIDEO) respond(422, ['ok' => false, 'error' => 'El video es muy pesado (máximo 300 MB). Mandáselo a los novios por WhatsApp.']);
    $nombreDrive = date('Ymd-His') . '-' . bin2hex(random_bytes(6)) . '.' . TIPOS[$tipo];
    $r = driveScript(['action' => 'iniciarVideo', 'name' => $nombreDrive, 'mimeType' => $tipo, 'size' => $total, 'author' => $nombre], 60);
    if (!$r || empty($r['ok']) || empty($r['url'])) respond(502, ['ok' => false, 'error' => 'No pudimos empezar la subida. Probá de nuevo en un rato.']);
    $id = bin2hex(random_bytes(16));
    file_put_contents($archivoSesion($id), json_encode([
        'url' => $r['url'], 'total' => $total, 'nombre' => $nombre, 'nombre_drive' => $nombreDrive,
        'original' => mb_substr(basename((string)($_POST['archivo'] ?? '')), 0, 200), 'creado' => time(),
    ]));
    respond(200, ['ok' => true, 'id' => $id, 'parte' => PARTE]);
}

if ($accion === 'parte') {
    [$id, $s] = leerSesion($archivoSesion);
    $inicio = (int)($_POST['inicio'] ?? -1);
    $f = $_FILES['parte'] ?? null;
    if (!$f || is_array($f['name']) || $f['error'] !== UPLOAD_ERR_OK) respond(422, ['ok' => false, 'error' => 'Se cortó la conexión. Probá de nuevo.']);
    $n = (int)$f['size'];
    $esUltima = $inicio + $n === (int)$s['total'];
    if ($inicio < 0 || $n <= 0 || $n > PARTE || $inicio + $n > (int)$s['total'] || (!$esUltima && $n !== PARTE)) {
        respond(422, ['ok' => false, 'error' => 'Parte inválida.']);
    }
    $r = driveScript(['action' => 'parteVideo', 'url' => $s['url'], 'start' => $inicio, 'total' => $s['total'],
        'data' => base64_encode((string)file_get_contents($f['tmp_name']))], 150);
    if (!$r || empty($r['ok'])) respond(502, ['ok' => false, 'error' => 'Se cortó la subida. Reintentando…', 'reintentar' => true]);
    if (!empty($r['done'])) terminar($id, $s, (string)$r['id'], $archivoSesion);
    respond(200, ['ok' => true, 'next' => (int)$r['next']]);
}

if ($accion === 'estado') {
    [$id, $s] = leerSesion($archivoSesion);
    $r = driveScript(['action' => 'estadoVideo', 'url' => $s['url'], 'total' => $s['total']], 60);
    if (!$r || empty($r['ok'])) respond(502, ['ok' => false, 'error' => 'No pudimos retomar la subida.']);
    if (!empty($r['done'])) terminar($id, $s, (string)$r['id'], $archivoSesion);
    respond(200, ['ok' => true, 'next' => (int)$r['next']]);
}

respond(400, ['ok' => false, 'error' => 'Acción desconocida.']);
