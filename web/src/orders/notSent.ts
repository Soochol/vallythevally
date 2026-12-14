export class GatewayNotSent extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GatewayNotSent";
  }
}
