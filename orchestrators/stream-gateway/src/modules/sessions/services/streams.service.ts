import { Injectable } from "@pso/http";
import { appConfig } from "../../../.app/configs/app.config";
import { StreamRegistry } from "../domain/stream-registry";

/**
 * The application's stream sessions (provider exported by the streams module). All logic is in StreamRegistry, which unit tests build
 * with their own settings and clock; this provider binds it to the validated configuration of the process.
 */
@Injectable()
export class StreamsService extends StreamRegistry {
  constructor() {
    super(appConfig().stream);
    this.startSweeper();
  }
}
