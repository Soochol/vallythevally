use std::path::Path;
use std::process::Command;

use contract::audit::*;
use contract::client_device::{ClientApp, ClientDevice, ClientOs};
use contract::broker_profile::*;
use contract::documents::*;
use contract::email_login::*;
use contract::envelope::*;
use contract::feed::*;
use contract::gateway::*;
use contract::heatmap_catalog::*;
use contract::ops::{OpsAccounts, OpsAssist, OpsAssistCalls, OpsAssistChange, OpsAssistControl, OpsAssistSettings, OpsAssistUsage, OpsBacktestQueue, OpsBoard, OpsBoardKind, OpsCell, OpsConnectionUse, OpsFeedLag, OpsFeedLatency, OpsFeedLimits, OpsHubStatus, OpsMailControl, OpsMailLimit, OpsQueryLanes, OpsReadClass, OpsReads, OpsRealtimeLimits, OpsRejections, OpsScreenerCopy, OpsServiceSettings, OpsSignup, OpsSourcePhase, OpsStatus, OpsStoryUse, OpsSurface, OpsTapStatus, OpsTraffic, OpsTrafficRange, OpsUpstream, OpsUsageCeilings, OpsVisitorAccessChange, Role, SignupGate, VisitorAccess};
use contract::orders_user::{order_answer_limit_module, OrderAuditResultRequest, OrderIntentBatchItem, OrderIntentBatchReply, OrderResultBatchItem, OrderResultBatchReply, OrderIntentLedgerReply, OrderIntentOpen, OrderIntentOpenList, OrderIntentReply, OrderIntentRequest, OrderIntentState, OrderLedgerRefusal, OrderLedgerResult, OrderLedgerSnapshot, OrderLedgerView, OrderResultLedgerReply, OrderSendStartRequest};
use contract::key_owner::{KeyOwnerFingerprint, KeyOwnerHolder, KeyOwnerBeat, KeyOwnerBeatReply, KeyOwnerChange, KeyOwnerClaim, KeyOwnerClaimed, KeyOwnerConflict, KeyOwnerErrorCode, KeyOwnerPlace, KeyOwnerState, KeyOwnerView};
use contract::device::DeviceKeyBinding;
use contract::secret::SecretText;
use contract::session::{ApiErrorBody, LoginProvider, SessionView};
use contract::source::MarketOrigin;
use contract::order_diagnostic::{OrderAnswerStage, OrderBrokerFault, OrderDiagnostic, OrderDiagnosticRequest, OrderUnknownCause};
use contract::ticket::*;
use contract::vault_blob::{VaultBlob, VaultBlobConflict, VaultBlobDelete, VaultBlobPut, VaultBlobView, VaultKdf};
use contract::{Broker, SymbolCode};
use ts_rs::TS;

const DIR: &str = "web/src/api/generated/contract";

fn repo_root() -> &'static Path {
    Path::new(concat!(env!("CARGO_MANIFEST_DIR"), "/../.."))
}

fn git(args: &[&str]) -> String {
    let out = Command::new("git").arg("-C").arg(repo_root()).args(args).output().expect("git을 실행할 수 없습니다");
    assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
    String::from_utf8(out.stdout).unwrap()
}

fn generated<T: TS + 'static>() -> (String, String) {
    let file = T::output_path().expect("export 대상 타입").display().to_string();
    (file, T::export_to_string().unwrap())
}

fn all_generated() -> Vec<(String, String)> {
    vec![
        generated::<SymbolCode>(),
        generated::<Broker>(),
        generated::<MarketOrigin>(),
        generated::<SecretText>(),
        generated::<FeedChannel>(),
        generated::<FeedVenue>(),
        generated::<SymbolId>(),
        generated::<Sequence>(),
        generated::<StreamKey>(),
        generated::<TradeSide>(),
        generated::<TradePrint>(),
        generated::<BookLevel>(),
        generated::<BookRange>(),
        generated::<BookState>(),
        generated::<QuoteState>(),
        generated::<PrintVenue>(),
        generated::<ExpectedFill>(),
        generated::<MinuteBar>(),
        generated::<MinuteBars>(),
        generated::<IndexState>(),
        generated::<ProgramRow>(),
        generated::<BrokerRow>(),
        generated::<BrokersState>(),
        generated::<AfterHoursState>(),
        generated::<ExpectedState>(),
        generated::<ViMarket>(),
        generated::<ViDirection>(),
        generated::<ViRow>(),
        generated::<ViFrame>(),
        generated::<WhaleSide>(),
        generated::<WhaleRow>(),
        generated::<WhaleTierRow>(),
        generated::<WhaleSummaryRow>(),
        generated::<WhaleFrame>(),
        generated::<FrameKind>(),
        generated::<FeedBody>(),
        generated::<FeedFrame>(),
        generated::<FeedClientMessage>(),
        generated::<FeedRejectReason>(),
        generated::<SourceState>(),
        generated::<FeedCloseReason>(),
        generated::<FeedServerMessage>(),
        generated::<Audience>(),
        generated::<TicketRequest>(),
        generated::<TicketGrant>(),
        generated::<BrokerKey>(),
        generated::<BrokerToken>(),
        generated::<KeyBundle>(),
        generated::<TokenReturn>(),
        generated::<RecipientKeyId>(),
        generated::<GatewayAccount>(),
        generated::<BuyingPower>(),
        generated::<CreditBuyingPower>(),
        generated::<AccountFunds>(),
        generated::<Fill>(),
        generated::<RequestId>(),
        generated::<BrokerAccountNo>(),
        generated::<IdempotencyKey>(),
        generated::<OrderNo>(),
        generated::<BrokerAccountRef>(),
        generated::<OrderSide>(),
        generated::<OrderVenue>(),
        generated::<OrderPrice>(),
        generated::<OrderFunding>(),
        generated::<OrderCommand>(),
        generated::<SignedOrder>(),
        generated::<SignedOrderSwitch>(),
        generated::<SignedOrderResolution>(),
        generated::<LeaseUntil>(),
        generated::<GatewayCall>(),
        generated::<AccountBalance>(),
        generated::<Holding>(),
        generated::<OpenOrder>(),
        generated::<OrderChange>(),
        generated::<OrderEvent>(),
        generated::<UnservedPast>(),
        generated::<GatewayReply>(),
        generated::<RealizedSale>(),
        generated::<GatewayErrorCode>(),
        generated::<GatewayError>(),
        generated::<GatewayOutcome>(),
        generated::<GatewayResponse>(),
        generated::<AccountUpdate>(),
        generated::<AccountUpdateOrderState>(),
        generated::<AccountUpdateOrder>(),
        generated::<AccountUpdateHolding>(),
        generated::<BrokerSessionState>(),
        generated::<BrokerRefusal>(),
        generated::<OrderUnresolved>(),
        generated::<OrderUnresolvedList>(),
        generated::<DeviceKeyBinding>(),
        generated::<LoginProvider>(),
        generated::<SessionView>(),
        generated::<ApiErrorBody>(),
        generated::<DocumentKind>(),
        generated::<StoredDocument>(),
        generated::<DocumentWrite>(),
        generated::<DocumentDelete>(),
        generated::<DrawingOp>(),
        generated::<DrawingPatch>(),
        generated::<DocumentConflict>(),
        generated::<DocumentChange>(),
        generated::<DocumentChanges>(),
        generated::<JournalChartContext>(),
        generated::<JournalEntry>(),
        generated::<JournalMonth>(),
        generated::<VaultSyncAction>(),
        generated::<ClientOs>(),
        generated::<ClientApp>(),
        generated::<ClientDevice>(),
        generated::<OrderAuditResult>(),
        generated::<OrderResolvedBy>(),
        generated::<AuditTicketAudience>(),
        generated::<AuditEvent>(),
        generated::<AuditEntry>(),
        generated::<AuditRecord>(),
        generated::<AuditPage>(),
        generated::<FillDay>(),
        generated::<FillCost>(),
        generated::<VaultKdf>(),
        generated::<VaultBlob>(),
        generated::<VaultBlobView>(),
        generated::<VaultBlobConflict>(),
        generated::<VaultBlobPut>(),
        generated::<VaultBlobDelete>(),
        generated::<BarVenue>(),
        generated::<GatewayBar>(),
        generated::<CatalogTheme>(),
        generated::<CatalogReasonSource>(),
        generated::<CatalogSymbolReason>(),
        generated::<CatalogThemeChange>(),
        generated::<HeatmapCatalogChanges>(),
        generated::<HeatmapCatalog>(),
        generated::<HeatmapCatalogPublish>(),
        generated::<CatalogConflict>(),
        generated::<KeyField>(),
        generated::<TokenPolicy>(),
        generated::<SecretRetention>(),
        generated::<EgressRule>(),
        generated::<ClientOrderId>(),
        generated::<MockRule>(),
        generated::<AmendRule>(),
        generated::<FillNotice>(),
        generated::<PriceKind>(),
        generated::<PriceKinds>(),
        generated::<VenueSet>(),
        generated::<TradingCapabilities>(),
        generated::<BrokerProfile>(),
        generated::<KeyOwnerFingerprint>(),
        generated::<KeyOwnerHolder>(),
        generated::<KeyOwnerPlace>(),
        generated::<KeyOwnerClaim>(),
        generated::<KeyOwnerState>(),
        generated::<KeyOwnerClaimed>(),
        generated::<KeyOwnerErrorCode>(),
        generated::<KeyOwnerConflict>(),
        generated::<KeyOwnerBeat>(),
        generated::<KeyOwnerBeatReply>(),
        generated::<KeyOwnerView>(),
        generated::<KeyOwnerChange>(),
        generated::<OrderAuditOrigin>(),
        generated::<OrderIntentKind>(),
        generated::<OrderIntentRequest>(),
        generated::<OrderIntentState>(),
        generated::<OrderIntentReply>(),
        generated::<OrderAuditResultRequest>(),
        generated::<OrderIntentOpen>(),
        generated::<OrderIntentOpenList>(),
        generated::<OrderSendStartRequest>(),
        generated::<OrderAnswerStage>(),
        generated::<OrderBrokerFault>(),
        generated::<OrderUnknownCause>(),
        generated::<OrderDiagnostic>(),
        generated::<OrderDiagnosticRequest>(),
        generated::<OrderLedgerSnapshot>(),
        generated::<OrderLedgerResult>(),
        generated::<OrderLedgerView>(),
        generated::<OrderIntentLedgerReply>(),
        generated::<OrderResultLedgerReply>(),
        generated::<OrderLedgerRefusal>(),
        generated::<OrderIntentBatchItem>(),
        generated::<OrderIntentBatchReply>(),
        generated::<OrderResultBatchItem>(),
        generated::<OrderResultBatchReply>(),
        generated::<Role>(),
        generated::<OpsSurface>(),
        generated::<OpsCell<u32>>(),
        generated::<OpsStatus>(),
        generated::<OpsAccounts>(),
        generated::<OpsReads>(),
        generated::<OpsReadClass>(),
        generated::<OpsRejections>(),
        generated::<OpsQueryLanes>(),
        generated::<OpsBacktestQueue>(),
        generated::<OpsBoardKind>(),
        generated::<OpsBoard>(),
        generated::<OpsScreenerCopy>(),
        generated::<OpsSourcePhase>(),
        generated::<OpsUpstream>(),
        generated::<OpsAssist>(),
        generated::<OpsAssistUsage>(),
        generated::<OpsStoryUse>(),
        generated::<OpsAssistSettings>(),
        generated::<OpsAssistChange>(),
        generated::<OpsAssistControl>(),
        generated::<OpsHubStatus>(),
        generated::<OpsTapStatus>(),
        generated::<OpsFeedLag>(),
        generated::<OpsFeedLatency>(),
        generated::<OpsConnectionUse>(),
        generated::<OpsTraffic>(),
        generated::<OpsTrafficRange>(),
        generated::<OpsRealtimeLimits>(),
        generated::<OpsFeedLimits>(),
        generated::<OpsAssistCalls>(),
        generated::<OpsMailLimit>(),
        generated::<OpsMailControl>(),
        generated::<OpsUsageCeilings>(),
        generated::<VisitorAccess>(),
        generated::<SignupGate>(),
        generated::<OpsSignup>(),
        generated::<OpsVisitorAccessChange>(),
        generated::<OpsServiceSettings>(),
        generated::<LoginMethods>(),
        generated::<EmailLoginRequest>(),
        generated::<EmailLoginSent>(),
        generated::<EmailLoginCode>(),
        generated::<EmailLoginToken>(),
        generated::<SignupRefusal>(),
        generated::<LoginProgress>(),
        generated::<LoginLinkOffer>(),
        generated::<LoginLinkChoice>(),
    ]
}

#[test]
fn generated_typescript_matches_the_committed_files() {
    let ours = all_generated();
    let mut committed: Vec<String> = git(&["ls-tree", "-r", "--name-only", "HEAD", &format!("{DIR}/")]).lines().map(|line| format!("contract/{}", line.trim_start_matches(&format!("{DIR}/")))).collect();
    committed.sort();
    let mut names: Vec<String> = ours.iter().map(|(file, _)| file.clone()).collect();
    names.sort();
    assert_eq!(names, committed, "생성 파일 목록이 커밋과 다릅니다");
    for (file, text) in ours {
        let head = git(&["show", &format!("HEAD:web/src/api/generated/{file}")]);
        assert_eq!(text, head, "{file}가 커밋된 것과 다릅니다. cargo test로 다시 만들고 함께 커밋하세요");
    }
}

#[test]
fn the_broker_profile_data_module_matches_the_committed_file() {
    let text = broker_profiles_module();
    let path = repo_root().join("web/src/api/generated/brokerProfiles.ts");
    if std::fs::read_to_string(&path).ok().as_deref() != Some(text.as_str()) {
        std::fs::write(&path, &text).expect("brokerProfiles.ts를 쓸 수 없습니다");
    }
    let head = git(&["show", "HEAD:web/src/api/generated/brokerProfiles.ts"]);
    assert_eq!(text, head, "brokerProfiles.ts가 커밋된 것과 다릅니다. cargo test로 다시 만들고 함께 커밋하세요");
}

#[test]
fn the_order_no_limit_module_matches_the_committed_file() {
    let text = order_no_limit_module();
    let path = repo_root().join("web/src/api/generated/orderNoLimit.ts");
    if std::fs::read_to_string(&path).ok().as_deref() != Some(text.as_str()) {
        std::fs::write(&path, &text).expect("orderNoLimit.ts를 쓸 수 없습니다");
    }
    let head = git(&["show", "HEAD:web/src/api/generated/orderNoLimit.ts"]);
    assert_eq!(text, head, "orderNoLimit.ts가 커밋된 것과 다릅니다. cargo test로 다시 만들고 함께 커밋하세요");
}

#[test]
fn the_order_answer_limit_module_matches_the_committed_file() {
    let text = order_answer_limit_module();
    let path = repo_root().join("web/src/api/generated/orderAnswerLimit.ts");
    if std::fs::read_to_string(&path).ok().as_deref() != Some(text.as_str()) {
        std::fs::write(&path, &text).expect("orderAnswerLimit.ts를 쓸 수 없습니다");
    }
    let head = git(&["show", "HEAD:web/src/api/generated/orderAnswerLimit.ts"]);
    assert_eq!(text, head, "orderAnswerLimit.ts가 커밋된 것과 다릅니다. cargo test로 다시 만들고 함께 커밋하세요");
}

#[test]
fn order_numbers_stop_at_the_one_shared_limit() {
    assert!(OrderNo::parse(&"1".repeat(ORDER_NO_MAX_BYTES)).is_ok());
    assert!(OrderNo::parse(&"1".repeat(ORDER_NO_MAX_BYTES + 1)).is_err());
}

fn field_names(declaration: &str) -> Vec<String> {
    let bytes = declaration.as_bytes();
    let mut names = Vec::new();
    for (index, _) in declaration.match_indices(':') {
        let mut end = index;
        if end > 0 && bytes[end - 1] == b'?' {
            end -= 1;
        }
        let start = declaration[..end].rfind(|c: char| !(c.is_ascii_alphanumeric() || c == '_')).map_or(0, |i| i + 1);
        if start < end {
            names.push(declaration[start..end].to_owned());
        }
    }
    names
}

#[test]
fn client_requests_have_no_account_identifier_field() {
    let requests = [
        FeedClientMessage::decl(),
        GatewayCall::decl(),
        BrokerAccountRef::decl(),
        OrderCommand::decl(),
        SignedOrder::decl(),
        SignedOrderSwitch::decl(),
        SignedOrderResolution::decl(),
        TicketRequest::decl(),
        DeviceKeyBinding::decl(),
        DocumentWrite::decl(),
        DocumentDelete::decl(),
        DrawingOp::decl(),
        DrawingPatch::decl(),
        KeyBundle::decl(),
        BrokerKey::decl(),
        BrokerToken::decl(),
        HeatmapCatalogPublish::decl(),
        KeyOwnerClaim::decl(),
        KeyOwnerBeat::decl(),
        OrderIntentRequest::decl(),
        OrderAuditResultRequest::decl(),
    ];
    let forbidden = ["account", "accountId", "account_id", "tenant", "tenantId", "user", "userId", "owner"];
    for declaration in requests {
        let names = field_names(&declaration);
        assert!(!names.is_empty(), "{declaration}");
        for name in names {
            assert!(!forbidden.contains(&name.as_str()), "요청 타입에 계정 식별자 칸 `{name}`이 있다: {declaration}");
        }
    }
    assert!(field_names("type A = { brokerAccount: string, quantity?: number }").contains(&"quantity".to_owned()));
}
