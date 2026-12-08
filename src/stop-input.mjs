export function readStopInput(input) {
  return new Promise(resolve => {
    const chunks = [];
    let bytes = 0;
    const timer = setTimeout(() => done(), 35);
    function done(value) {
      clearTimeout(timer);
      input.off('data', data);
      input.off('end', end);
      input.off('error', error);
      input.destroy();
      resolve(value);
    }
    function data(chunk) {
      bytes += chunk.length;
      if (bytes > 256 * 1024) done();
      else chunks.push(chunk);
    }
    function end() {
      try { done(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { done(); }
    }
    function error() { done(); }
    input.on('data', data);
    input.once('end', end);
    input.once('error', error);
  });
}
