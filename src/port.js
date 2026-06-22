import net from "node:net";

function canListen(port) {
  return new Promise((resolve) => {
    const server = net.createServer();

    server.once("error", () => resolve(false));
    server.once("listening", () => {
      server.close(() => resolve(true));
    });
    server.listen(port, "0.0.0.0");
  });
}

export async function findAvailablePort(preferredPort, attempts = 20) {
  for (let offset = 0; offset < attempts; offset += 1) {
    const port = preferredPort + offset;
    if (await canListen(port)) {
      return port;
    }
  }

  throw new Error(
    `No available port found from ${preferredPort} to ${
      preferredPort + attempts - 1
    }`,
  );
}
