export async function request(path, { token, key, method = 'GET', body, headers = {}, signal } = {}) {
  const content = body instanceof FormData ? body : body === undefined ? undefined : JSON.stringify(body);
  const response = await fetch(path, {
    method, signal, body: content,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(key ? { 'X-API-Key': key } : {}),
      ...(typeof content === 'string' ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
  });
  if (response.status === 204) return null;
  if (response.ok && response.headers.get('Content-Type')?.startsWith('image/')) return response.blob();
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    const error = new Error(data?.error?.message || 'The API could not be reached. Please try again.');
    error.status = response.status;
    throw error;
  }
  return data;
}

export function uploadImage(file, token, onProgress) {
  return new Promise((resolve, reject) => {
    const form = new FormData();
    form.append('image', file);
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/images/upload');
    xhr.responseType = 'json';
    xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    xhr.timeout = 60000;
    xhr.upload.onprogress = event => {
      if (event.lengthComputable) onProgress(Math.min(99, Math.round(event.loaded / event.total * 100)));
    };
    xhr.onload = () => xhr.status === 201 ? resolve(xhr.response)
      : reject(new Error(xhr.response?.error?.message || 'The upload could not be completed.'));
    xhr.onerror = xhr.ontimeout = () => reject(new Error('The upload connection was interrupted.'));
    xhr.send(form);
  });
}

export function subscribe(token, { status, update }) {
  let socket;
  let timer;
  let active = true;
  let attempt = 0;
  function connect() {
    const url = new URL('/live', location.href);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    socket = new WebSocket(url);
    socket.onopen = () => socket.send(JSON.stringify({ token }));
    socket.onmessage = event => {
      const message = JSON.parse(event.data);
      if (message.type === 'ready') { attempt = 0; status(true); }
      if (message.type === 'job:update') update(message.job);
    };
    socket.onclose = event => {
      if (!active) return;
      status(false);
      if (event.code !== 4001) timer = setTimeout(connect, Math.min(1000 * 2 ** attempt++, 10000));
    };
  }
  connect();
  return () => {
    active = false;
    clearTimeout(timer);
    socket.onmessage = null;
    socket.close();
  };
}
