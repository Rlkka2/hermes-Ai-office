import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Put, StreamableFile } from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { memoryStorage } from "multer";
import { UploadedFile, UseInterceptors } from "@nestjs/common";
import type { OfficeEmployeeUpdate, OfficeSeatUpdate } from "@hermes/contracts";
import { OfficeService } from "./office.service";

@Controller("api/v1/office")
export class OfficeController {
  constructor(private readonly office: OfficeService) {}

  @Get("floors")
  floors() { return this.office.listFloors(); }

  @Post("floors")
  createFloor(@Body() body: unknown) { return this.office.createFloor(body); }

  @Put("floors/:floorId")
  updateFloor(@Param("floorId", new ParseUUIDPipe()) floorId: string, @Body() body: unknown) {
    return this.office.updateFloor(floorId, body);
  }

  @Delete("floors/:floorId")
  deleteFloor(@Param("floorId", new ParseUUIDPipe()) floorId: string) { return this.office.deleteFloor(floorId); }

  @Get("floors/:floorId/export")
  exportFloor(@Param("floorId", new ParseUUIDPipe()) floorId: string) { return this.office.exportFloor(floorId); }

  @Get("floors/:floorId/assets")
  assets(@Param("floorId", new ParseUUIDPipe()) floorId: string) { return this.office.listAssets(floorId); }

  @Post("floors/:floorId/assets")
  @UseInterceptors(FileInterceptor("file", { storage: memoryStorage(), limits: { fileSize: 8 * 1024 * 1024 } }))
  uploadAsset(@Param("floorId", new ParseUUIDPipe()) floorId: string, @UploadedFile() file: Express.Multer.File) {
    return this.office.uploadAsset(floorId, file);
  }

  @Get("floors/:floorId/assets/:assetId")
  async asset(@Param("floorId", new ParseUUIDPipe()) floorId: string, @Param("assetId") assetId: string) {
    const result = await this.office.readAsset(floorId, assetId);
    return new StreamableFile(result.buffer, { type: result.mimeType, disposition: `inline; filename="${result.fileName}"` });
  }

  @Get("floors/:floorId/package")
  async exportPackage(@Param("floorId", new ParseUUIDPipe()) floorId: string) {
    const result = await this.office.exportPackage(floorId);
    return new StreamableFile(result.buffer, { type: "application/zip", disposition: `attachment; filename="${result.fileName}"` });
  }

  @Post("floor-packages/import")
  @UseInterceptors(FileInterceptor("file", { storage: memoryStorage(), limits: { fileSize: 40 * 1024 * 1024 } }))
  importPackage(@UploadedFile() file: Express.Multer.File) {
    return this.office.importPackage(file?.buffer ?? Buffer.alloc(0));
  }

  @Post("floors/import")
  importFloor(@Body() body: unknown) { return this.office.importFloor(body); }

  @Patch("employees/:employeeId")
  rename(@Param("employeeId", new ParseUUIDPipe()) employeeId: string, @Body() body: Partial<OfficeEmployeeUpdate>) {
    return this.office.rename(employeeId, body.employeeName);
  }

  @Put("floors/:floorId/seats/:seatId")
  assign(
    @Param("floorId", new ParseUUIDPipe()) floorId: string,
    @Param("seatId") seatId: string,
    @Body() body: Partial<OfficeSeatUpdate>,
  ) {
    return this.office.assign(floorId, seatId, body.employeeId);
  }
}
