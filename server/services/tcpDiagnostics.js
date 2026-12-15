function attachTcpDiagnostics(server) {
  server.on('connection', socket => {
    const connection = {
      remoteIp: socket.remoteAddress,
      remotePort: socket.remotePort,
      localPort: socket.localPort
    };

    console.info('[tcp] connection', {
      timestamp: new Date().toISOString(),
      ...connection
    });

    socket.on('close', hadError => {
      console.info('[tcp] close', {
        timestamp: new Date().toISOString(),
        ...connection,
        hadError
      });
    });

    socket.on('error', error => {
      const code = typeof error.code === 'string' && /^[A-Z0-9_]+$/.test(error.code)
        ? error.code
        : 'UNKNOWN';
      console.warn('[tcp] socket error', {
        timestamp: new Date().toISOString(),
        ...connection,
        code
      });
    });
  });
}

module.exports = { attachTcpDiagnostics };
