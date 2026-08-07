import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Put, Query } from "@nestjs/common";
import { PublicShareService } from "./public-share.service";

@Controller("api/v1/office")
export class PublicationController {
  constructor(private readonly publicShare: PublicShareService) {}

  @Get("publications")
  list() { return this.publicShare.list(); }

  @Post("share-servers/access-request")
  requestAccess(@Body() body: unknown) { return this.publicShare.requestAccess(body); }

  @Get("share-servers/access-request")
  accessCredential(@Query("serverUrl") serverUrl: string) { return this.publicShare.accessCredential(serverUrl); }

  @Post("share-servers/access-request/refresh")
  refreshAccess(@Body() body: { serverUrl?: string }) { return this.publicShare.refreshAccess(body.serverUrl ?? ""); }

  @Get("floors/:floorId/publication")
  get(@Param("floorId", new ParseUUIDPipe()) floorId: string) { return this.publicShare.get(floorId); }

  @Put("floors/:floorId/publication")
  configure(@Param("floorId", new ParseUUIDPipe()) floorId: string, @Body() body: unknown) { return this.publicShare.configure(floorId, body); }

  @Post("floors/:floorId/publication/remote-room")
  createRoom(@Param("floorId", new ParseUUIDPipe()) floorId: string, @Body() body: unknown) { return this.publicShare.createRemoteRoom(floorId, body); }

  @Delete("floors/:floorId/publication")
  remove(@Param("floorId", new ParseUUIDPipe()) floorId: string) { return this.publicShare.remove(floorId); }
}
