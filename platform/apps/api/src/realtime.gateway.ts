import { WebSocketGateway, WebSocketServer } from "@nestjs/websockets";
import { Server } from "socket.io";

@WebSocketGateway({
  cors: { origin: (process.env.WEB_ORIGIN ?? "http://127.0.0.1:5173").split(",") },
  transports: ["websocket", "polling"],
})
export class RealtimeGateway {
  @WebSocketServer()
  server!: Server;

  runUpdated(runIds: string[]) {
    this.server.emit("runs.updated", { runIds, occurredAt: new Date().toISOString() });
  }

  officeUpdated() {
    this.server.emit("office.updated", { occurredAt: new Date().toISOString() });
  }
}
