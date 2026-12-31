const ACCOUNT_PATH: &str = "/api/dostk/acnt";
const ORDER_PATH: &str = "/api/dostk/ordr";
const CREDIT_ORDER_PATH: &str = "/api/dostk/crdordr";
const STOCK_INFO_PATH: &str = "/api/dostk/stkinfo";

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub enum TradingApiId {
    Ka00001,
    Kt00001,
    Kt00018,
    Ka10075,
    Kt00011,
    Kt00012,
    Kt20017,
    Kt00007,
    Kt00009,
    Ka10073,
    Kt10000,
    Kt10001,
    Kt10002,
    Kt10003,
    Kt10006,
    Kt10007,
    Kt10008,
    Kt10009,
}

impl TradingApiId {
    pub const ORDER_WRITES: [TradingApiId; 8] = [
        TradingApiId::Kt10000,
        TradingApiId::Kt10001,
        TradingApiId::Kt10002,
        TradingApiId::Kt10003,
        TradingApiId::Kt10006,
        TradingApiId::Kt10007,
        TradingApiId::Kt10008,
        TradingApiId::Kt10009,
    ];

    pub fn is_order_write(self) -> bool {
        Self::ORDER_WRITES.contains(&self)
    }

    pub const fn path(self) -> &'static str {
        match self {
            TradingApiId::Ka00001 | TradingApiId::Kt00001 | TradingApiId::Kt00018 | TradingApiId::Ka10075 | TradingApiId::Kt00011 | TradingApiId::Kt00012 | TradingApiId::Kt00007 | TradingApiId::Kt00009 | TradingApiId::Ka10073 => ACCOUNT_PATH,
            TradingApiId::Kt20017 => STOCK_INFO_PATH,
            TradingApiId::Kt10000 | TradingApiId::Kt10001 | TradingApiId::Kt10002 | TradingApiId::Kt10003 => ORDER_PATH,
            TradingApiId::Kt10006 | TradingApiId::Kt10007 | TradingApiId::Kt10008 | TradingApiId::Kt10009 => CREDIT_ORDER_PATH,
        }
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            TradingApiId::Ka00001 => "ka00001",
            TradingApiId::Kt00001 => "kt00001",
            TradingApiId::Kt00018 => "kt00018",
            TradingApiId::Ka10075 => "ka10075",
            TradingApiId::Kt00011 => "kt00011",
            TradingApiId::Kt00012 => "kt00012",
            TradingApiId::Kt20017 => "kt20017",
            TradingApiId::Kt00007 => "kt00007",
            TradingApiId::Kt00009 => "kt00009",
            TradingApiId::Ka10073 => "ka10073",
            TradingApiId::Kt10000 => "kt10000",
            TradingApiId::Kt10001 => "kt10001",
            TradingApiId::Kt10002 => "kt10002",
            TradingApiId::Kt10003 => "kt10003",
            TradingApiId::Kt10006 => "kt10006",
            TradingApiId::Kt10007 => "kt10007",
            TradingApiId::Kt10008 => "kt10008",
            TradingApiId::Kt10009 => "kt10009",
        }
    }
}

impl TradingApiId {
    pub const BUYABLE_READ: TradingApiId = TradingApiId::Kt00011;
}

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub enum ApiId {
    /// 접근토큰 발급
    Au10001,
    Au10002,
    /// 종목정보 리스트
    Ka10099,
    /// 종목정보 하나
    Ka10100,
    Ka10101,
    /// 지정종목 정보(여러 종목 현재가, 한 번에 100개까지)
    Ka10095,
    /// 주식기본정보(시가총액, PER, 250일 최고·최저 등)
    Ka10001,
    /// 주식 분봉
    Ka10080,
    Ka11080,
    /// 주식 일봉
    Ka10081,
    Ka11081,
    /// 주식 주봉
    Ka10082,
    Ka11082,
    /// 주식 월봉
    Ka10083,
    Ka11083,
    Ka10094,
    Ka11094,
    /// 업종 분봉
    Ka20005,
    /// 업종 일봉
    Ka20006,
    /// 업종 주봉
    Ka20007,
    /// 업종 월봉
    Ka20008,
    Ka20019,
    Ka10008,
    Ka10059,
    /// 주식호가(10단 호가와 총잔량)
    Ka10004,
    /// 체결정보(당일 체결 목록)
    Ka10003,
    /// 종목시간별프로그램매매추이
    Ka90008,
    Ka10032,
    Ka10030,
    Ka10023,
    Ka10027,
    Ka10029,
    Ka10058,
    Ka10065,
    Ka10035,
    Ka10020,
    Ka10033,
    Ka90003,
    Ka00198,
    Ka20003,
    Ka10051,
    Ka90005,
    Ka90010,
    Ka10131,
    Ka90001,
    Ka90002,
    Ka10054,
    Ka10016,
    Ka10017,
    Ka90013,
    Ka10060,
    Ka10066,
    Ka10086,
    Ka90004,
    Ka07020,
    Ka07021,
}

impl ApiId {
    pub const ALL: [ApiId; 56] = [ApiId::Au10001, ApiId::Au10002, ApiId::Ka10099, ApiId::Ka10100, ApiId::Ka10101, ApiId::Ka10095, ApiId::Ka10001, ApiId::Ka10080, ApiId::Ka11080, ApiId::Ka10081, ApiId::Ka11081, ApiId::Ka10082, ApiId::Ka11082, ApiId::Ka10083, ApiId::Ka11083, ApiId::Ka10094, ApiId::Ka11094, ApiId::Ka20005, ApiId::Ka20006, ApiId::Ka20007, ApiId::Ka20008, ApiId::Ka20019, ApiId::Ka10008, ApiId::Ka10059, ApiId::Ka10004, ApiId::Ka10003, ApiId::Ka90008, ApiId::Ka10032, ApiId::Ka10030, ApiId::Ka10023, ApiId::Ka10027, ApiId::Ka10029, ApiId::Ka10058, ApiId::Ka10065, ApiId::Ka10035, ApiId::Ka10020, ApiId::Ka10033, ApiId::Ka90003, ApiId::Ka00198, ApiId::Ka20003, ApiId::Ka10051, ApiId::Ka90005, ApiId::Ka90010, ApiId::Ka10131, ApiId::Ka90001, ApiId::Ka90002, ApiId::Ka10054, ApiId::Ka10016, ApiId::Ka10017, ApiId::Ka90013, ApiId::Ka10060, ApiId::Ka10066, ApiId::Ka10086, ApiId::Ka90004, ApiId::Ka07020, ApiId::Ka07021];

    pub fn is_token_api(self) -> bool {
        matches!(self, ApiId::Au10001 | ApiId::Au10002)
    }

    pub fn from_wire(text: &str) -> Option<ApiId> {
        ApiId::ALL.into_iter().find(|id| id.as_str() == text)
    }

    pub const fn path(self) -> &'static str {
        match self {
            ApiId::Au10001 => "/oauth2/token",
            ApiId::Au10002 => "/oauth2/revoke",
            ApiId::Ka10099
            | ApiId::Ka10100
            | ApiId::Ka10101
            | ApiId::Ka10095
            | ApiId::Ka10001
            | ApiId::Ka10058
            | ApiId::Ka10059
            | ApiId::Ka10003
            | ApiId::Ka90003
            | ApiId::Ka10054
            | ApiId::Ka10016
            | ApiId::Ka10017
            | ApiId::Ka90004
            | ApiId::Ka00198 => "/api/dostk/stkinfo",
            ApiId::Ka10032
            | ApiId::Ka10030
            | ApiId::Ka10023
            | ApiId::Ka10027
            | ApiId::Ka10029
            | ApiId::Ka10065
            | ApiId::Ka10035
            | ApiId::Ka10020
            | ApiId::Ka10033 => "/api/dostk/rkinfo",
            ApiId::Ka10004 | ApiId::Ka10066 | ApiId::Ka10086 | ApiId::Ka90008 | ApiId::Ka90005 | ApiId::Ka90010 | ApiId::Ka90013 => "/api/dostk/mrkcond",
            ApiId::Ka10008 | ApiId::Ka10131 => "/api/dostk/frgnistt",
            ApiId::Ka90001 | ApiId::Ka90002 => "/api/dostk/thme",
            ApiId::Ka20003 | ApiId::Ka10051 => "/api/dostk/sect",
            ApiId::Ka10060
            | ApiId::Ka10080
            | ApiId::Ka11080
            | ApiId::Ka10081
            | ApiId::Ka11081
            | ApiId::Ka10082
            | ApiId::Ka11082
            | ApiId::Ka10083
            | ApiId::Ka11083
            | ApiId::Ka10094
            | ApiId::Ka11094
            | ApiId::Ka20005
            | ApiId::Ka20006
            | ApiId::Ka20007
            | ApiId::Ka20008
            | ApiId::Ka20019 => "/api/dostk/chart",
            ApiId::Ka07020 | ApiId::Ka07021 => "/api/dostk/news",
        }
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            ApiId::Au10001 => "au10001",
            ApiId::Au10002 => "au10002",
            ApiId::Ka10099 => "ka10099",
            ApiId::Ka10100 => "ka10100",
            ApiId::Ka10101 => "ka10101",
            ApiId::Ka10095 => "ka10095",
            ApiId::Ka10001 => "ka10001",
            ApiId::Ka10080 => "ka10080",
            ApiId::Ka11080 => "ka11080",
            ApiId::Ka10081 => "ka10081",
            ApiId::Ka11081 => "ka11081",
            ApiId::Ka10082 => "ka10082",
            ApiId::Ka11082 => "ka11082",
            ApiId::Ka10083 => "ka10083",
            ApiId::Ka11083 => "ka11083",
            ApiId::Ka10094 => "ka10094",
            ApiId::Ka11094 => "ka11094",
            ApiId::Ka20005 => "ka20005",
            ApiId::Ka20006 => "ka20006",
            ApiId::Ka20007 => "ka20007",
            ApiId::Ka20008 => "ka20008",
            ApiId::Ka20019 => "ka20019",
            ApiId::Ka10008 => "ka10008",
            ApiId::Ka10059 => "ka10059",
            ApiId::Ka10004 => "ka10004",
            ApiId::Ka10003 => "ka10003",
            ApiId::Ka90008 => "ka90008",
            ApiId::Ka10032 => "ka10032",
            ApiId::Ka10030 => "ka10030",
            ApiId::Ka10023 => "ka10023",
            ApiId::Ka10027 => "ka10027",
            ApiId::Ka10029 => "ka10029",
            ApiId::Ka10058 => "ka10058",
            ApiId::Ka10065 => "ka10065",
            ApiId::Ka10035 => "ka10035",
            ApiId::Ka10020 => "ka10020",
            ApiId::Ka10033 => "ka10033",
            ApiId::Ka90003 => "ka90003",
            ApiId::Ka00198 => "ka00198",
            ApiId::Ka20003 => "ka20003",
            ApiId::Ka10051 => "ka10051",
            ApiId::Ka90005 => "ka90005",
            ApiId::Ka90010 => "ka90010",
            ApiId::Ka10131 => "ka10131",
            ApiId::Ka90001 => "ka90001",
            ApiId::Ka90002 => "ka90002",
            ApiId::Ka10054 => "ka10054",
            ApiId::Ka10016 => "ka10016",
            ApiId::Ka10017 => "ka10017",
            ApiId::Ka90013 => "ka90013",
            ApiId::Ka10060 => "ka10060",
            ApiId::Ka10066 => "ka10066",
            ApiId::Ka10086 => "ka10086",
            ApiId::Ka90004 => "ka90004",
            ApiId::Ka07020 => "ka07020",
            ApiId::Ka07021 => "ka07021",
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub enum Endpoint {
    Market(ApiId),
    Trading(TradingApiId),
}

impl Endpoint {
    pub const ISSUE: Endpoint = Endpoint::Market(ApiId::Au10001);
    pub const REVOKE: Endpoint = Endpoint::Market(ApiId::Au10002);

    pub const fn path(self) -> &'static str {
        match self {
            Endpoint::Market(id) => id.path(),
            Endpoint::Trading(id) => id.path(),
        }
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            Endpoint::Market(id) => id.as_str(),
            Endpoint::Trading(id) => id.as_str(),
        }
    }

    pub const fn market(self) -> Option<ApiId> {
        match self {
            Endpoint::Market(id) => Some(id),
            Endpoint::Trading(_) => None,
        }
    }
}

impl From<ApiId> for Endpoint {
    fn from(id: ApiId) -> Endpoint {
        Endpoint::Market(id)
    }
}

impl From<TradingApiId> for Endpoint {
    fn from(id: TradingApiId) -> Endpoint {
        Endpoint::Trading(id)
    }
}

impl PartialEq<ApiId> for Endpoint {
    fn eq(&self, other: &ApiId) -> bool {
        self.market() == Some(*other)
    }
}
