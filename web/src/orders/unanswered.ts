export class OrderUnanswered extends Error {
  constructor(readonly sent: boolean) {
    super(sent ? "주문 서버에 보낸 뒤 답을 받지 못했다" : "주문 서버에 보내지 못했다");
    this.name = "OrderUnanswered";
  }
}
