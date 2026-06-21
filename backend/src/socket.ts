// src/socket.ts
import { Server } from "socket.io";

let io: Server | null = null;

export function initSocket(server: any) {
  io = new Server(server, {
    cors: { origin: "*" }, // or your frontend origin, e.g. "http://localhost:3000"
  });
  io.on("connection", (socket) => {
    socket.on("join", (room: string) => socket.join(room));
  });
  return io;
}

export function emitAgentEvent(room: string, ev: unknown) {
  io?.to(room).emit("agent:event", ev);
}
