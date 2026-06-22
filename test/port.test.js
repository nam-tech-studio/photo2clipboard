import assert from "node:assert/strict";
import net from "node:net";
import test from "node:test";
import { findAvailablePort } from "../src/port.js";

test("findAvailablePort skips a busy port", async (t) => {
  const busyServer = net.createServer();
  await new Promise((resolve, reject) => {
    busyServer.once("error", reject);
    busyServer.listen(0, "0.0.0.0", resolve);
  });
  t.after(() => busyServer.close());

  const busyPort = busyServer.address().port;
  const port = await findAvailablePort(busyPort, 2);

  assert.notEqual(port, busyPort);
});
