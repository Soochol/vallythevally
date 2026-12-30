use broker_core::account::{Unreadable, stock_code};
use broker_core::toss_seats::is_kr_stock;
use contract::gateway::{AccountBalance, AccountFunds, BrokerAccountNo, BuyingPower, Fill, FillCost, Holding, OpenOrder, OrderNo, OrderPrice, OrderSide, OrderVenue};
use serde::Deserialize;

use crate::parse::{parse_decimal_i64, parse_decimal_u32, parse_decimal_u64, parse_iso8601_ms, parse_ratio_percent_centi};

#[derive(Deserialize)]
struct ResultEnvelope<T> {
    result: T,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TossAccount {
    pub account_no: BrokerAccountNo,
    pub account_seq: i64,
    pub account_type: String,
}

#[derive(Deserialize)]
struct AccountItem {
    #[serde(rename = "accountNo")]
    account_no: String,
    #[serde(rename = "accountSeq")]
    account_seq: i64,
    #[serde(rename = "accountType")]
    account_type: String,
}

pub fn parse_accounts(body: &str) -> Result<Vec<TossAccount>, Unreadable> {
    let envelope: ResultEnvelope<Vec<AccountItem>> = serde_json::from_str(body).map_err(|_| Unreadable("계좌 응답 형식"))?;
    let mut accounts = Vec::new();
    for item in envelope.result {
        if item.account_type != "BROKERAGE" {
            continue;
        }
        let account_no = BrokerAccountNo::parse(item.account_no.trim()).map_err(|_| Unreadable("계좌번호"))?;
        accounts.push(TossAccount { account_no, account_seq: item.account_seq, account_type: item.account_type });
    }
    Ok(accounts)
}

#[derive(Deserialize)]
struct BuyingPowerResult {
    #[serde(default)]
    currency: String,
    #[serde(rename = "cashBuyingPower")]
    cash_buying_power: String,
}

pub fn parse_buying_power(body: &str, price: u32) -> Result<BuyingPower, Unreadable> {
    let envelope: ResultEnvelope<BuyingPowerResult> = serde_json::from_str(body).map_err(|_| Unreadable("주문가능금액 응답 형식"))?;
    if !envelope.result.currency.is_empty() && envelope.result.currency != "KRW" {
        return Err(Unreadable("원화 계좌가 아님"));
    }
    let cash_won = parse_decimal_u64(&envelope.result.cash_buying_power).ok_or(Unreadable("현금 주문가능금액"))?;
    let cash_quantity = if price > 0 { cash_won / u64::from(price) } else { 0 };
    Ok(BuyingPower {
        cash_won,
        cash_quantity,
        margin_won: None,
        margin_quantity: None,
        deposit_won: Some(cash_won),
        unpaid_won: 0,
        stock_rate_centi: None,
        account_rate_centi: Some(10_000),
        applied_rate_centi: Some(10_000),
    })
}

#[derive(Deserialize)]
struct SellableQuantityResult {
    #[serde(rename = "sellableQuantity")]
    sellable_quantity: String,
}

pub fn parse_sellable_quantity(body: &str) -> Result<u64, Unreadable> {
    let envelope: ResultEnvelope<SellableQuantityResult> = serde_json::from_str(body).map_err(|_| Unreadable("매도가능수량 응답 형식"))?;
    parse_decimal_u64(&envelope.result.sellable_quantity).ok_or(Unreadable("매도가능수량"))
}

#[derive(Deserialize)]
struct CurrencyAmount {
    krw: String,
}

#[derive(Deserialize)]
struct OverviewMarketValue {
    amount: CurrencyAmount,
}

#[derive(Deserialize)]
struct OverviewProfitLoss {
    amount: CurrencyAmount,
    #[serde(default)]
    rate: String,
}

#[derive(Deserialize)]
struct HoldingMarketValue {
    amount: String,
}

#[derive(Deserialize)]
struct HoldingProfitLoss {
    amount: String,
}

#[derive(Deserialize)]
struct HoldingItem {
    symbol: String,
    #[serde(rename = "marketCountry")]
    market_country: String,
    currency: String,
    quantity: String,
    #[serde(rename = "lastPrice")]
    last_price: String,
    #[serde(rename = "averagePurchasePrice")]
    average_purchase_price: String,
    #[serde(rename = "marketValue")]
    market_value: HoldingMarketValue,
    #[serde(rename = "profitLoss")]
    profit_loss: HoldingProfitLoss,
}

#[derive(Deserialize)]
struct HoldingsResult {
    #[serde(rename = "totalPurchaseAmount")]
    total_purchase_amount: CurrencyAmount,
    #[serde(rename = "marketValue")]
    market_value: OverviewMarketValue,
    #[serde(rename = "profitLoss")]
    profit_loss: OverviewProfitLoss,
    #[serde(default)]
    items: Vec<HoldingItem>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TossHoldings {
    pub balance: AccountBalance,
    pub holdings: Vec<Holding>,
    pub profit_rate_centi: Option<i32>,
}

pub fn parse_holdings(body: &str) -> Result<TossHoldings, Unreadable> {
    let envelope: ResultEnvelope<HoldingsResult> = serde_json::from_str(body).map_err(|_| Unreadable("보유종목 응답 형식"))?;
    let result = envelope.result;
    let purchase_won = parse_decimal_i64(&result.total_purchase_amount.krw).ok_or(Unreadable("총매입금액"))?;
    let evaluation_won = parse_decimal_i64(&result.market_value.amount.krw).ok_or(Unreadable("총평가금액"))?;
    let profit_won = parse_decimal_i64(&result.profit_loss.amount.krw).ok_or(Unreadable("총평가손익"))?;
    let profit_rate_centi = parse_ratio_percent_centi(&result.profit_loss.rate);

    let mut holdings = Vec::new();
    for item in result.items {
        if item.market_country != "KR" || item.currency != "KRW" {
            continue;
        }
        let Ok(symbol) = stock_code(&item.symbol) else {
            continue;
        };
        if !is_kr_stock(&symbol) {
            continue;
        }
        let quantity = parse_decimal_u64(&item.quantity).ok_or(Unreadable("보유수량"))?;
        if quantity == 0 {
            continue;
        }
        let average_price = parse_decimal_u32(&item.average_purchase_price).ok_or(Unreadable("평균단가"))?;
        let current_price = parse_decimal_u32(&item.last_price).ok_or(Unreadable("현재가"))?;
        let item_evaluation = parse_decimal_i64(&item.market_value.amount).ok_or(Unreadable("종목 평가금액"))?;
        let item_profit = parse_decimal_i64(&item.profit_loss.amount).ok_or(Unreadable("종목 평가손익"))?;
        holdings.push(Holding {
            symbol,
            quantity,
            sellable_quantity: quantity,
            average_price,
            current_price,
            evaluation_won: item_evaluation,
            profit_won: item_profit,
            credit: false,
            loan_date: None,
        });
    }

    Ok(TossHoldings {
        balance: AccountBalance { purchase_won, evaluation_won, profit_won, asset_won: None },
        holdings,
        profit_rate_centi,
    })
}

pub fn parse_funds(buying_power_body: &str) -> Result<AccountFunds, Unreadable> {
    let power = parse_buying_power(buying_power_body, 0)?;
    let deposit_won = i64::try_from(power.cash_won).map_err(|_| Unreadable("예수금 범위 초과"))?;
    Ok(AccountFunds {
        deposit_won,
        next_day_deposit_won: deposit_won,
        settled_deposit_won: deposit_won,
        withdrawable_won: None,
        loan_won: None,
        collateral_rate_centi: None,
    })
}

#[derive(Deserialize)]
struct OrderExecutionItem {
    #[serde(rename = "filledQuantity")]
    filled_quantity: String,
    #[serde(default, rename = "averageFilledPrice")]
    average_filled_price: Option<String>,
    #[serde(default, rename = "filledAt")]
    filled_at: Option<String>,
    #[serde(default)]
    commission: Option<String>,
    #[serde(default)]
    tax: Option<String>,
}

impl OrderExecutionItem {
    fn cost(&self, side: OrderSide) -> Option<FillCost> {
        let fee = parse_decimal_u64(self.commission.as_deref()?)?;
        let tax = match (self.tax.as_deref(), side) {
            (Some(tax), _) => parse_decimal_u64(tax)?,
            (None, OrderSide::Buy) => 0,
            (None, OrderSide::Sell) => return None,
        };
        Some(FillCost { fee, tax })
    }
}

#[derive(Deserialize)]
struct OrderItem {
    #[serde(rename = "orderId")]
    order_id: String,
    symbol: String,
    side: String,
    #[serde(rename = "orderType")]
    order_type: String,
    #[serde(default)]
    price: Option<String>,
    quantity: String,
    currency: String,
    #[serde(rename = "orderedAt")]
    ordered_at: String,
    execution: OrderExecutionItem,
}

#[derive(Deserialize)]
struct OrdersPageResult {
    #[serde(default)]
    orders: Vec<OrderItem>,
    #[serde(default, rename = "nextCursor")]
    next_cursor: Option<String>,
    #[serde(default, rename = "hasNext")]
    has_next: bool,
}

fn parse_side(side: &str) -> Result<OrderSide, Unreadable> {
    match side {
        "BUY" => Ok(OrderSide::Buy),
        "SELL" => Ok(OrderSide::Sell),
        _ => Err(Unreadable("주문 방향")),
    }
}

pub fn parse_open_orders(body: &str) -> Result<(Vec<OpenOrder>, Option<String>), Unreadable> {
    let envelope: ResultEnvelope<OrdersPageResult> = serde_json::from_str(body).map_err(|_| Unreadable("미체결 응답 형식"))?;
    let mut orders = Vec::new();
    for item in envelope.result.orders {
        if item.currency != "KRW" {
            continue;
        }
        let Ok(symbol) = stock_code(&item.symbol) else {
            continue;
        };
        if !is_kr_stock(&symbol) {
            continue;
        }
        let quantity = parse_decimal_u32(&item.quantity).ok_or(Unreadable("주문수량"))?;
        let filled = parse_decimal_u32(&item.execution.filled_quantity).ok_or(Unreadable("체결수량"))?;
        if filled > quantity {
            return Err(Unreadable("체결수량이 주문수량보다 큼"));
        }
        let remaining_quantity = quantity - filled;
        let price = match item.order_type.as_str() {
            "MARKET" => OrderPrice::Market,
            "LIMIT" => {
                let raw = item.price.as_deref().ok_or(Unreadable("지정가 누락"))?;
                OrderPrice::Limit { price: parse_decimal_u32(raw).ok_or(Unreadable("주문가격"))? }
            }
            _ => continue,
        };
        let order_no = OrderNo::parse(item.order_id.trim()).map_err(|_| Unreadable("주문번호"))?;
        let placed_at_ms = parse_iso8601_ms(&item.ordered_at).ok_or(Unreadable("주문 시각"))?;
        orders.push(OpenOrder {
            order_no,
            symbol,
            side: parse_side(&item.side)?,
            price,
            quantity,
            remaining_quantity,
            placed_at_ms,
            credit: false,
            route: None,
        });
    }
    let next_cursor = if envelope.result.has_next { envelope.result.next_cursor.filter(|cursor| !cursor.is_empty()) } else { None };
    Ok((orders, next_cursor))
}

pub fn parse_closed_orders(body: &str) -> Result<(Vec<Fill>, Option<String>), Unreadable> {
    let envelope: ResultEnvelope<OrdersPageResult> = serde_json::from_str(body).map_err(|_| Unreadable("체결 응답 형식"))?;
    let mut fills = Vec::new();
    for item in envelope.result.orders {
        if item.currency != "KRW" {
            continue;
        }
        let Ok(symbol) = stock_code(&item.symbol) else {
            continue;
        };
        if !is_kr_stock(&symbol) {
            continue;
        }
        let quantity = parse_decimal_u64(&item.execution.filled_quantity).ok_or(Unreadable("체결수량"))?;
        if quantity == 0 {
            continue;
        }
        let price_str = item.execution.average_filled_price.as_deref().or(item.price.as_deref()).ok_or(Unreadable("체결가"))?;
        let price = parse_decimal_u32(price_str).ok_or(Unreadable("체결가"))?;
        let filled_at_ms = item
            .execution
            .filled_at
            .as_deref()
            .and_then(parse_iso8601_ms)
            .or_else(|| parse_iso8601_ms(&item.ordered_at))
            .ok_or(Unreadable("체결 시각"))?;
        let order_no = OrderNo::parse(item.order_id.trim()).map_err(|_| Unreadable("주문번호"))?;
        let side = parse_side(&item.side)?;
        fills.push(Fill {
            order_no,
            symbol,
            side,
            quantity,
            price,
            filled_at_ms,
            venue: OrderVenue::Sor,
            cost: item.execution.cost(side),
        });
    }
    let next_cursor = if envelope.result.has_next { envelope.result.next_cursor.filter(|cursor| !cursor.is_empty()) } else { None };
    Ok((fills, next_cursor))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_accounts_selects_brokerage_accounts_only() {
        let body = r#"{"result":[
            {"accountNo":"12345678901","accountSeq":3,"accountType":"BROKERAGE"},
            {"accountNo":"22345678902","accountSeq":4,"accountType":"PENSION_SAVINGS"},
            {"accountNo":"32345678903","accountSeq":5,"accountType":"OVERSEAS_DERIVATIVES"}
        ]}"#;
        let accounts = parse_accounts(body).unwrap();
        assert_eq!(accounts.len(), 1);
        assert_eq!((accounts[0].account_no.as_str(), accounts[0].account_seq, accounts[0].account_type.as_str()), ("12345678901", 3, "BROKERAGE"));
    }

    #[test]
    fn parse_buying_power_produces_cash_only_100_percent_margin() {
        let body = r#"{"result":{"currency":"KRW","cashBuyingPower":"5000000"}}"#;
        let power = parse_buying_power(body, 70_000).unwrap();
        assert_eq!(power.cash_won, 5_000_000);
        assert_eq!(power.cash_quantity, 71);
        assert_eq!(power.margin_won, None);
        assert_eq!(power.margin_quantity, None);
        assert_eq!(power.account_rate_centi, Some(10_000));
        assert!(!power.margin_available());
        assert_eq!(parse_buying_power(body, 0).unwrap().cash_quantity, 0);
        assert!(parse_buying_power(r#"{"result":{"currency":"USD","cashBuyingPower":"100"}}"#, 70_000).is_err());
    }

    #[test]
    fn parse_sellable_quantity_reads_decimal_string() {
        assert_eq!(parse_sellable_quantity(r#"{"result":{"sellableQuantity":"100"}}"#).unwrap(), 100);
        assert!(parse_sellable_quantity(r#"{"result":{"sellableQuantity":"-1"}}"#).is_err());
    }

    #[test]
    fn parse_holdings_and_funds_extract_krw_balance_holdings_and_ratio() {
        let holdings_body = r#"{"result":{
            "totalPurchaseAmount":{"krw":"6500000","usd":"1000"},
            "marketValue":{"amount":{"krw":"7200000","usd":"1100"},"amountAfterCost":{"krw":"7050000","usd":"1080"}},
            "profitLoss":{"amount":{"krw":"700000","usd":"100"},"amountAfterCost":{"krw":"550000","usd":"80"},"rate":"0.1516","rateAfterCost":"0.1406"},
            "dailyProfitLoss":{"amount":{"krw":"50000"},"rate":"0.007"},
            "items":[
                {
                    "symbol":"005930","name":"삼성전자","marketCountry":"KR","currency":"KRW",
                    "quantity":"100","lastPrice":"72000","averagePurchasePrice":"65000",
                    "marketValue":{"purchaseAmount":"6500000","amount":"7200000","amountAfterCost":"7050000"},
                    "profitLoss":{"amount":"700000","amountAfterCost":"550000","rate":"0.1077","rateAfterCost":"0.0846"},
                    "dailyProfitLoss":{"amount":"50000","rate":"0.007"},
                    "cost":{"tax":"0","commission":"0"}
                },
                {
                    "symbol":"AAPL","name":"애플","marketCountry":"US","currency":"USD",
                    "quantity":"5","lastPrice":"220","averagePurchasePrice":"200",
                    "marketValue":{"purchaseAmount":"1000","amount":"1100","amountAfterCost":"1080"},
                    "profitLoss":{"amount":"100","amountAfterCost":"80","rate":"0.10","rateAfterCost":"0.08"},
                    "dailyProfitLoss":{"amount":"10","rate":"0.01"},
                    "cost":{"tax":"0","commission":"0"}
                }
            ]
        }}"#;
        let parsed = parse_holdings(holdings_body).unwrap();
        assert_eq!(parsed.balance, AccountBalance { purchase_won: 6_500_000, evaluation_won: 7_200_000, profit_won: 700_000, asset_won: None });
        assert_eq!(parsed.profit_rate_centi, Some(1_516));
        assert_eq!(parsed.holdings.len(), 1);
        assert_eq!(parsed.holdings[0].symbol.as_str(), "005930");
        assert_eq!((parsed.holdings[0].quantity, parsed.holdings[0].sellable_quantity, parsed.holdings[0].average_price, parsed.holdings[0].current_price, parsed.holdings[0].evaluation_won, parsed.holdings[0].profit_won, parsed.holdings[0].credit), (100, 100, 65_000, 72_000, 7_200_000, 700_000, false));

        let bp_body = r#"{"result":{"currency":"KRW","cashBuyingPower":"3000000"}}"#;
        let funds = parse_funds(bp_body).unwrap();
        assert_eq!(funds, AccountFunds { deposit_won: 3_000_000, next_day_deposit_won: 3_000_000, settled_deposit_won: 3_000_000, withdrawable_won: None, loan_won: None, collateral_rate_centi: None });
        assert!(parse_funds(r#"{"result":{"currency":"USD","cashBuyingPower":"100"}}"#).is_err());
    }

    #[test]
    fn parse_open_and_closed_orders_handle_kr_orders_and_cursors() {
        let open_body = r#"{"result":{"orders":[
            {
                "orderId":"bAGzNvMOOTa5Uy0xVzYNbxDJ3Qpobwau4jDF3hyZZGWbpHm7wha8CFZc7aXVOWAl",
                "symbol":"005930","side":"BUY","orderType":"LIMIT","timeInForce":"DAY","status":"PARTIAL_FILLED",
                "price":"70000","quantity":"10","orderAmount":null,"currency":"KRW",
                "orderedAt":"2026-03-29T09:30:00.000+09:00","canceledAt":null,
                "execution":{"filledQuantity":"3","averageFilledPrice":"70000","filledAmount":"210000","commission":"0","tax":"0","filledAt":null,"settlementDate":null}
            },
            {
                "orderId":"us-order-1","symbol":"AAPL","side":"BUY","orderType":"LIMIT","timeInForce":"DAY","status":"PENDING",
                "price":"200.5","quantity":"1","orderAmount":null,"currency":"USD",
                "orderedAt":"2026-03-29T09:30:00.000+09:00","canceledAt":null,
                "execution":{"filledQuantity":"0","averageFilledPrice":null,"filledAmount":null,"commission":null,"tax":null,"filledAt":null,"settlementDate":null}
            }
        ],"nextCursor":"open-page-2","hasNext":true}}"#;
        let (open, open_cursor) = parse_open_orders(open_body).unwrap();
        assert_eq!(open.len(), 1);
        assert_eq!(open[0].order_no.as_str(), "bAGzNvMOOTa5Uy0xVzYNbxDJ3Qpobwau4jDF3hyZZGWbpHm7wha8CFZc7aXVOWAl");
        assert_eq!((open[0].symbol.as_str(), open[0].side, open[0].price, open[0].quantity, open[0].remaining_quantity), ("005930", OrderSide::Buy, OrderPrice::Limit { price: 70_000 }, 10, 7));
        assert_eq!(open_cursor.as_deref(), Some("open-page-2"));

        let closed_body = r#"{"result":{"orders":[
            {
                "orderId":"ord_filled_1","symbol":"005930","side":"SELL","orderType":"LIMIT","timeInForce":"DAY","status":"FILLED",
                "price":"71000","quantity":"5","orderAmount":null,"currency":"KRW",
                "orderedAt":"2026-03-29T09:30:00.000+09:00","canceledAt":null,
                "execution":{"filledQuantity":"5","averageFilledPrice":"71100","filledAmount":"355500","commission":"0","tax":"0","filledAt":"2026-03-29T09:31:15.250+09:00","settlementDate":"2026-03-31"}
            },
            {
                "orderId":"ord_canceled_0","symbol":"000660","side":"BUY","orderType":"LIMIT","timeInForce":"DAY","status":"CANCELED",
                "price":"180000","quantity":"2","orderAmount":null,"currency":"KRW",
                "orderedAt":"2026-03-29T09:30:00.000+09:00","canceledAt":"2026-03-29T09:32:00.000+09:00",
                "execution":{"filledQuantity":"0","averageFilledPrice":null,"filledAmount":null,"commission":null,"tax":null,"filledAt":null,"settlementDate":null}
            }
        ],"nextCursor":"cursor-page-2","hasNext":true}}"#;
        let (fills, cursor) = parse_closed_orders(closed_body).unwrap();
        assert_eq!(fills.len(), 1);
        assert_eq!((fills[0].order_no.as_str(), fills[0].symbol.as_str(), fills[0].side, fills[0].quantity, fills[0].price, fills[0].venue), ("ord_filled_1", "005930", OrderSide::Sell, 5, 71_100, OrderVenue::Sor));
        assert_eq!(fills[0].filled_at_ms, parse_iso8601_ms("2026-03-29T09:31:15.250+09:00").unwrap());
        assert_eq!(cursor.as_deref(), Some("cursor-page-2"));
    }

    #[test]
    fn a_closed_order_carries_its_own_fee_and_tax_and_a_sale_without_tax_stays_unknown() {
        let cost = |side: &str, commission: &str, tax: &str| {
            let body = format!(
                r#"{{"result":{{"orders":[{{"orderId":"o1","symbol":"005930","side":"{side}","orderType":"LIMIT","price":"71000","quantity":"5","currency":"KRW","orderedAt":"2026-03-29T09:30:00.000+09:00","execution":{{"filledQuantity":"5","averageFilledPrice":"71100","commission":{commission},"tax":{tax},"filledAt":"2026-03-29T09:31:15.250+09:00"}}}}],"nextCursor":null,"hasNext":false}}}}"#
            );
            parse_closed_orders(&body).unwrap().0[0].cost
        };
        assert_eq!(cost("SELL", "\"53\"", "\"711\""), Some(FillCost { fee: 53, tax: 711 }));
        assert_eq!(cost("BUY", "\"53\"", "null"), Some(FillCost { fee: 53, tax: 0 }));
        assert_eq!(cost("SELL", "\"53\"", "null"), None);
        assert_eq!(cost("BUY", "null", "null"), None);
    }

    #[test]
    fn non_six_char_krw_symbols_are_skipped_without_aborting_valid_rows() {
        let holdings_body = r#"{"result":{
            "totalPurchaseAmount":{"krw":"6500000"},
            "marketValue":{"amount":{"krw":"7200000"}},
            "profitLoss":{"amount":{"krw":"700000"},"rate":"0.1077"},
            "items":[
                {
                    "symbol":"KR103501GE37","name":"국고채","marketCountry":"KR","currency":"KRW",
                    "quantity":"10","lastPrice":"10000","averagePurchasePrice":"10000",
                    "marketValue":{"amount":"100000"},"profitLoss":{"amount":"0"}
                },
                {
                    "symbol":"J5123456","name":"신주인수권","marketCountry":"KR","currency":"KRW",
                    "quantity":"5","lastPrice":"500","averagePurchasePrice":"400",
                    "marketValue":{"amount":"2500"},"profitLoss":{"amount":"500"}
                },
                {
                    "symbol":"005930","name":"삼성전자","marketCountry":"KR","currency":"KRW",
                    "quantity":"100","lastPrice":"72000","averagePurchasePrice":"65000",
                    "marketValue":{"amount":"7200000"},"profitLoss":{"amount":"700000"}
                }
            ]
        }}"#;
        let parsed = parse_holdings(holdings_body).unwrap();
        assert_eq!(parsed.holdings.len(), 1);
        assert_eq!(parsed.holdings[0].symbol.as_str(), "005930");

        let open_body = r#"{"result":{"orders":[
            {
                "orderId":"ord-bond-1","symbol":"KR103501GE37","side":"BUY","orderType":"LIMIT",
                "price":"10000","quantity":"1","currency":"KRW",
                "orderedAt":"2026-03-29T09:30:00.000+09:00","execution":{"filledQuantity":"0"}
            },
            {
                "orderId":"ord-kr-1","symbol":"005930","side":"BUY","orderType":"LIMIT",
                "price":"70000","quantity":"2","currency":"KRW",
                "orderedAt":"2026-03-29T09:30:00.000+09:00","execution":{"filledQuantity":"0"}
            }
        ],"nextCursor":null,"hasNext":false}}"#;
        let (open, open_cursor) = parse_open_orders(open_body).unwrap();
        assert_eq!(open.len(), 1);
        assert_eq!(open[0].order_no.as_str(), "ord-kr-1");
        assert_eq!(open_cursor, None);

        let closed_body = r#"{"result":{"orders":[
            {
                "orderId":"ord-warrant-1","symbol":"J5123456","side":"SELL","orderType":"LIMIT",
                "price":"500","quantity":"3","currency":"KRW",
                "orderedAt":"2026-03-29T09:30:00.000+09:00",
                "execution":{"filledQuantity":"3","averageFilledPrice":"500","filledAt":"2026-03-29T09:31:00.000+09:00"}
            },
            {
                "orderId":"ord-fill-1","symbol":"005930","side":"SELL","orderType":"LIMIT",
                "price":"71000","quantity":"4","currency":"KRW",
                "orderedAt":"2026-03-29T09:30:00.000+09:00",
                "execution":{"filledQuantity":"4","averageFilledPrice":"71000","filledAt":"2026-03-29T09:31:00.000+09:00"}
            }
        ],"nextCursor":null,"hasNext":false}}"#;
        let (fills, closed_cursor) = parse_closed_orders(closed_body).unwrap();
        assert_eq!(fills.len(), 1);
        assert_eq!(fills[0].order_no.as_str(), "ord-fill-1");
        assert_eq!(closed_cursor, None);
    }
}
