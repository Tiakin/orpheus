import { createHash } from "node:crypto";
import { createConnection, createServer, type Server } from "node:net";

const RESPONSE = "opened";
const TIMEOUT_MS = 5000;

export async function acquireSingleInstance(userData: string, openWindow: () => void): Promise<Server | null> {
  const hash = createHash("sha256").update(userData.toLowerCase()).digest("hex");
  const pipe = String.raw`\\.\pipe\orpheus-${hash}`;
  const server = createServer((socket) => {
    socket.on("error", (error) => console.error("[Orpheus] Activation connection failed:", error));
    try {
      openWindow();
      socket.end(RESPONSE);
    } catch (error) {
      console.error("[Orpheus] Could not reopen the window:", error);
      socket.destroy();
    }
  });

  const acquired = await new Promise<boolean>((resolve, reject) => {
    const onError = (error: NodeJS.ErrnoException) => {
      if (error.code === "EADDRINUSE") resolve(false);
      else reject(error);
    };
    server.once("error", onError);
    server.listen(pipe, () => {
      server.off("error", onError);
      resolve(true);
    });
  });

  if (acquired) {
    server.on("error", (error) => console.error("[Orpheus] Activation listener failed:", error));
    return server;
  }

  await new Promise<void>((resolve, reject) => {
    const socket = createConnection(pipe);
    let response = "";
    socket.setTimeout(TIMEOUT_MS, () => socket.destroy(new Error("Timed out waiting for the running application.")));
    socket.on("data", (data) => { response += data.toString(); });
    socket.on("end", () => {
      if (response === RESPONSE) resolve();
      else reject(new Error("The running application did not acknowledge the activation request."));
    });
    socket.on("error", reject);
  });
  return null;
}
