/**
 * SyncReading: servidor pessoal, roda dentro da SUA conta Google.
 * Guarda livros, posições e marcações na pasta "SyncReading" do seu Drive.
 *
 * Instalação: veja docs/INSTALAR.md. Execute configurar() uma vez no editor.
 */
var API_VERSION = 1;
var DRIVE = 'https://www.googleapis.com/drive/v3/files';
var UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
var SHARDS = { pos: 'posicoes', book: 'livros', cover: 'capas', note: 'marcacoes', stat: 'tempo' };
var MAX_CHUNK = 8 * 1024 * 1024;

/** Execute no editor: autoriza o script e mostra o código secreto. */
function configurar() {
  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty('secret')) props.setProperty('secret', newSecret_());
  if (!props.getProperty('epoch')) props.setProperty('epoch', Utilities.getUuid());
  folder_('root');
  folder_('books');
  console.log('CÓDIGO SECRETO: ' + props.getProperty('secret'));
}

/** Execute no editor se perder um aparelho: desconecta todos. */
function trocarCodigo() {
  PropertiesService.getScriptProperties().setProperty('secret', newSecret_());
  configurar();
}

function newSecret_() {
  return (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
}

function doGet() {
  return json_({ ok: true, app: 'syncreading', version: API_VERSION });
}

function doPost(e) {
  try {
    var req = JSON.parse(e.postData.contents);
    if (!authorized_(req.secret)) return json_({ ok: false, error: 'unauthorized' });
    var actions = {
      ping: ping_, sync: sync_, uploadStart: uploadStart_, uploadChunk: uploadChunk_,
      uploadStatus: uploadStatus_, download: download_, deleteFile: deleteFile_
    };
    if (!Object.prototype.hasOwnProperty.call(actions, req.action))
      return json_({ ok: false, error: 'unknown-action' });
    var out = actions[req.action](req);
    out.ok = true;
    out.now = Date.now();
    return json_(out);
  } catch (err) {
    return json_({ ok: false, error: String((err && err.message) || err) });
  }
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function authorized_(given) {
  var secret = PropertiesService.getScriptProperties().getProperty('secret');
  if (!secret || typeof given !== 'string' || given.length !== secret.length) return false;
  var diff = 0;
  for (var i = 0; i < secret.length; i++) diff |= secret.charCodeAt(i) ^ given.charCodeAt(i);
  return diff === 0;
}

function ping_() {
  return { version: API_VERSION };
}

/* ---------- sincronização ---------- */

/**
 * req: { epoch, cursor, changes: [{ k, v, t, d, dev, b }] }
 * Vence o registro com o instante (t) mais recente. O servidor é a autoridade.
 */
function sync_(req) {
  var props = PropertiesService.getScriptProperties();
  var changes = req.changes || [];
  var rev = Number(props.getProperty('rev') || 0);
  var epoch = props.getProperty('epoch');
  if (!changes.length && req.epoch === epoch && req.cursor === rev)
    return { epoch: epoch, cursor: rev, records: [], overwrote: [] };

  var lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    var all = props.getProperties();
    rev = Number(all.rev || 0);
    epoch = all.epoch;
    var cursor = req.epoch === epoch ? Number(req.cursor || 0) : 0;
    var now = Date.now();
    var loaded = {}, touched = {}, extra = {}, overwrote = [];
    var lost = false;
    var load = function (kind) {
      if (!loaded[kind]) {
        var got = readShard_(kind, all);
        if (got.lost) lost = true;
        loaded[kind] = got.records;
      }
      return loaded[kind];
    };

    var next = rev + 1;
    changes.forEach(function (c) {
      var kind = kindOf_(c.k);
      var records = load(kind);
      var old = Object.prototype.hasOwnProperty.call(records, c.k) ? records[c.k] : null;
      // Envio ao fechar o app: não substitui uma posição que aquele aparelho ainda não viu.
      // A mudança continua pendente nele e a próxima sincronização normal resolve, com aviso.
      if (req.flush && old && !old.d && old.dev !== c.dev && old.r > Number(c.b || 0)) return;
      var t = Math.min(Number(c.t) || 0, now + 1000);
      var dev = String(c.dev || '');
      if (old && (old.t > t || (old.t === t && old.dev >= dev))) {
        extra[c.k] = true;
        return;
      }
      if (old && kind === 'pos' && old.dev !== dev && old.r > Number(c.b || 0) && !old.d)
        overwrote.push(publicRecord_(c.k, old));
      records[c.k] = { v: c.d ? null : c.v, t: t, d: c.d ? 1 : 0, dev: dev, r: next };
      touched[kind] = true;
    });

    var kinds = Object.keys(touched);
    if (kinds.length) {
      // A revisão sobe ANTES da gravação: se a gravação falhar, o cliente reenvia
      // e ninguém fica achando que já recebeu o que não foi salvo.
      var bump = { rev: String(next) };
      kinds.forEach(function (kind) { bump['rev_' + kind] = String(next); all['rev_' + kind] = String(next); });
      props.setProperties(bump);
      rev = next;
      kinds.forEach(function (kind) { writeShard_(kind, loaded[kind], all); });
    }

    var records = [];
    if (!req.flush) Object.keys(SHARDS).forEach(function (kind) {
      var wanted = Number(all['rev_' + kind] || 0) > cursor;
      if (!wanted && !loaded[kind]) return;
      var shard = load(kind);
      Object.keys(shard).forEach(function (k) {
        if (shard[k].r > cursor || extra[k]) records.push(publicRecord_(k, shard[k]));
      });
    });

    if (lost) {
      // Um arquivo de dados sumiu do Drive: nova época faz os aparelhos reenviarem tudo.
      epoch = Utilities.getUuid();
      props.setProperty('epoch', epoch);
    }
    return { epoch: epoch, cursor: rev, records: records, overwrote: overwrote };
  } finally {
    lock.releaseLock();
  }
}

function publicRecord_(k, r) {
  return { k: k, v: r.v, t: r.t, d: r.d, dev: r.dev, r: r.r };
}

function kindOf_(k) {
  var m = /^([a-z]+):[A-Za-z0-9:_-]{1,200}$/.exec(String(k));
  if (!m || !Object.prototype.hasOwnProperty.call(SHARDS, m[1])) throw new Error('bad-key');
  return m[1];
}

function readShard_(kind, all) {
  var id = all['file_' + kind];
  if (!id) return { records: {}, lost: false };
  var res = drive_(DRIVE + '/' + id + '?alt=media', { method: 'get' }, [404]);
  if (res.getResponseCode() !== 404) {
    try { return { records: JSON.parse(res.getContentText('UTF-8')).records, lost: false }; }
    catch (err) { console.warn('Arquivo ilegível, será refeito: ' + SHARDS[kind]); }
  }
  // Sumiu ou está ilegível: começa outro arquivo. O antigo, se existir, fica no Drive.
  delete all['file_' + kind];
  PropertiesService.getScriptProperties().deleteProperty('file_' + kind);
  return { records: {}, lost: true };
}

function writeShard_(kind, records, all) {
  var body = JSON.stringify({ app: 'syncreading', records: records });
  var id = all['file_' + kind];
  if (!id) {
    // Cria já com o conteúdo: uma falha no meio não deixa um arquivo vazio registrado.
    var boundary = 'syncreading' + Utilities.getUuid().replace(/-/g, '');
    var part = '--' + boundary + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n';
    id = JSON.parse(drive_(UPLOAD + '?uploadType=multipart&fields=id', {
      method: 'post', contentType: 'multipart/related; boundary=' + boundary,
      payload: part + JSON.stringify({
        name: SHARDS[kind] + '.json', mimeType: 'application/json', parents: [folder_('root')]
      }) + '\r\n' + part + body + '\r\n--' + boundary + '--'
    }).getContentText()).id;
    all['file_' + kind] = id;
    PropertiesService.getScriptProperties().setProperty('file_' + kind, id);
    return;
  }
  drive_(UPLOAD + '/' + id + '?uploadType=media', {
    method: 'patch', contentType: 'application/json', payload: body
  });
}

/* ---------- arquivos dos livros ---------- */

function uploadStart_(req) {
  var id = bookId_(req.id);
  var size = Number(req.size);
  if (!(size > 0)) throw new Error('bad-size');
  var found = findBook_(id);
  if (found && Number(found.size) === size) return { done: true, fileId: found.id };
  var mime = String(req.mime || 'application/octet-stream');
  var res = drive_(UPLOAD + '?uploadType=resumable&fields=id', {
    method: 'post', contentType: 'application/json; charset=UTF-8',
    headers: { 'X-Upload-Content-Type': mime, 'X-Upload-Content-Length': String(size) },
    payload: JSON.stringify({
      name: String(req.name || id).slice(0, 200), mimeType: mime,
      parents: [folder_('books')], appProperties: { bookId: id }
    })
  });
  var headers = res.getHeaders();
  return { done: false, session: headers.Location || headers.location, next: 0 };
}

function uploadChunk_(req) {
  var total = Number(req.total), offset = Number(req.offset);
  var bytes = Utilities.base64Decode(req.data);
  if (!bytes.length || bytes.length > MAX_CHUNK) throw new Error('bad-chunk');
  return uploadResult_(drive_(session_(req.session), {
    method: 'put', followRedirects: false, contentType: 'application/octet-stream',
    headers: { 'Content-Range': 'bytes ' + offset + '-' + (offset + bytes.length - 1) + '/' + total },
    payload: bytes
  }, [308]));
}

function uploadStatus_(req) {
  return uploadResult_(drive_(session_(req.session), {
    method: 'put', followRedirects: false,
    headers: { 'Content-Range': 'bytes */' + Number(req.total) }
  }, [308]));
}

function uploadResult_(res) {
  if (res.getResponseCode() !== 308)
    return { done: true, fileId: JSON.parse(res.getContentText()).id };
  var h = res.getHeaders();
  var m = /-(\d+)$/.exec(h.Range || h.range || '');
  return { done: false, next: m ? Number(m[1]) + 1 : 0 };
}

function session_(url) {
  if (String(url).indexOf('https://www.googleapis.com/upload/drive/v3/files?') !== 0)
    throw new Error('bad-session');
  return String(url);
}

function download_(req) {
  var file = findBook_(bookId_(req.id));
  if (!file) throw new Error('file-not-found');
  var total = Number(file.size);
  var offset = Math.max(0, Number(req.offset) || 0);
  var length = Math.min(Number(req.length) || MAX_CHUNK, MAX_CHUNK, total - offset);
  if (length <= 0) throw new Error('bad-range');
  var res = drive_(DRIVE + '/' + file.id + '?alt=media', {
    method: 'get', headers: { Range: 'bytes=' + offset + '-' + (offset + length - 1) }
  });
  return { total: total, offset: offset, data: Utilities.base64Encode(res.getContent()) };
}

function deleteFile_(req) {
  var file = findBook_(bookId_(req.id));
  if (file) drive_(DRIVE + '/' + file.id, {
    method: 'patch', contentType: 'application/json', payload: JSON.stringify({ trashed: true })
  });
  return { trashed: Boolean(file) };
}

function bookId_(id) {
  if (!/^[a-f0-9]{64}$/.test(String(id))) throw new Error('bad-id');
  return String(id);
}

function findBook_(id) {
  var q = "appProperties has { key='bookId' and value='" + id + "' } and trashed=false";
  var res = drive_(DRIVE + '?fields=files(id,size)&pageSize=1&q=' + encodeURIComponent(q), { method: 'get' });
  return JSON.parse(res.getContentText()).files[0] || null;
}

/* ---------- Drive ---------- */

function folder_(which) {
  var props = PropertiesService.getScriptProperties();
  var key = 'folder_' + which;
  var id = props.getProperty(key);
  if (id) {
    var res = drive_(DRIVE + '/' + id + '?fields=trashed', { method: 'get' }, [404]);
    if (res.getResponseCode() === 200 && !JSON.parse(res.getContentText()).trashed) return id;
  }
  var meta = { name: which === 'root' ? 'SyncReading' : 'Livros', mimeType: 'application/vnd.google-apps.folder' };
  if (which !== 'root') meta.parents = [folder_('root')];
  id = JSON.parse(drive_(DRIVE + '?fields=id', {
    method: 'post', contentType: 'application/json', payload: JSON.stringify(meta)
  }).getContentText()).id;
  props.setProperty(key, id);
  return id;
}

function drive_(url, options, accept) {
  options.muteHttpExceptions = true;
  options.headers = options.headers || {};
  options.headers.Authorization = 'Bearer ' + ScriptApp.getOAuthToken();
  for (var attempt = 0; ; attempt++) {
    var res = UrlFetchApp.fetch(url, options);
    var code = res.getResponseCode();
    if ((code >= 200 && code < 300) || (accept && accept.indexOf(code) >= 0)) return res;
    if ((code === 429 || code >= 500) && attempt < 3) {
      Utilities.sleep(500 * Math.pow(2, attempt));
      continue;
    }
    throw new Error('drive-' + code + ': ' + res.getContentText().slice(0, 300));
  }
}
