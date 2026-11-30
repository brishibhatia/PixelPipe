const target = `http://127.0.0.1:${process.env.PORT || 3001}`;
export default {
  server: { proxy: { '/api': target, '/live': { target, ws: true } } },
};
