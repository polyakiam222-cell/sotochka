/**
 * Простое файловое хранилище (JSON) вместо памяти процесса.
 * Записи идут через очередь с дебаунсом 300 мс, запись атомарная
 * (сначала во временный файл, затем переименование) — переживает перезапуск.
 */
const fs = require('fs');
const path = require('path');

class Store {
  constructor(dir) {
    this.dir = dir;
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    this._timers = {};
  }

  file(name) {
    return path.join(this.dir, name + '.json');
  }

  load(name, fallback) {
    try {
      return JSON.parse(fs.readFileSync(this.file(name), 'utf8'));
    } catch (e) {
      return fallback;
    }
  }

  save(name, data) {
    clearTimeout(this._timers[name]);
    this._timers[name] = setTimeout(() => this._write(name, data), 300);
  }

  // немедленная запись (например, при завершении процесса)
  flush(name, data) {
    clearTimeout(this._timers[name]);
    this._write(name, data);
  }

  _write(name, data) {
    try {
      const tmp = this.file(name) + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(data));
      fs.renameSync(tmp, this.file(name));
    } catch (e) {
      console.error('store: не удалось записать', name, '-', e.message);
    }
  }
}

module.exports = Store;
