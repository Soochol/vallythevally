use backtest::cross::{CrossInput, rank_pct, rank_top};

struct Listed {
    code: &'static str,
    days: Vec<u32>,
    volume: Vec<f64>,
    values: Vec<f64>,
    eligible: Option<Vec<bool>>,
}

fn inputs(listed: &[Listed]) -> Vec<CrossInput<'_>> {
    listed.iter().map(|l| CrossInput { code: l.code, days: &l.days, volume: &l.volume, values: &l.values, eligible: l.eligible.as_deref() }).collect()
}

fn market() -> Vec<Listed> {
    vec![
        Listed { code: "000010", days: vec![0, 1, 2, 3], volume: vec![1.0, 1.0, 0.0, 1.0], values: vec![9.0, 9.0, 9.0, 1.0], eligible: None },
        Listed { code: "000020", days: vec![2, 3], volume: vec![1.0, 1.0], values: vec![5.0, 7.0], eligible: None },
        Listed { code: "000030", days: vec![0, 1, 3], volume: vec![1.0, 1.0, 1.0], values: vec![3.0, f64::NAN, 7.0], eligible: None },
        Listed { code: "000040", days: vec![0, 1, 2, 3], volume: vec![1.0, 1.0, 1.0, 1.0], values: vec![6.0, 2.0, 4.0, 8.0], eligible: Some(vec![true, true, true, false]) },
    ]
}

#[test]
fn rank_top_ranks_only_the_stocks_listed_and_traded_that_day() {
    let listed = market();
    let top = rank_top(&inputs(&listed), 2);
    assert_eq!(top[0], [true, true, false, false], "000010: 0·1일 1위, 2일은 거래량 0이라 빠짐, 3일은 값 1로 꼴찌");
    assert_eq!(top[1], [true, true], "000020: 2일에 처음 상장돼 그날부터만 순위에 든다");
    assert_eq!(top[2], [false, false, true], "000030: 1일은 값이 없어 빠지고 3일은 7로 공동 1위");
    assert_eq!(top[3], [true, true, true, false], "000040: 2일은 후보 둘 가운데 2위, 3일은 universe where가 거짓이라 빠짐");
    let days: Vec<usize> = (0..4).map(|d| listed.iter().zip(&top).filter(|(l, t)| l.days.iter().position(|x| *x == d).is_some_and(|i| t[i])).count()).collect();
    assert_eq!(days, [2, 2, 2, 2], "날마다 상위 2종목");
}

#[test]
fn equal_values_are_broken_by_stock_code() {
    let listed = market();
    let top = rank_top(&inputs(&listed), 1);
    assert_eq!((top[1][1], top[2][2]), (true, false), "3일: 000020과 000030이 7로 같으면 코드가 작은 000020");
}

#[test]
fn rank_pct_runs_from_100_for_the_largest_to_0_for_the_smallest_among_candidates() {
    let listed = market();
    let pct = rank_pct(&inputs(&listed));
    assert_eq!(pct[0][0], 100.0);
    assert_eq!(pct[3][0], 50.0);
    assert_eq!(pct[2][0], 0.0);
    assert!(pct[0][2].is_nan() && pct[2][1].is_nan() && pct[3][3].is_nan(), "후보가 아닌 날은 값이 없다");
    assert_eq!(pct[1][0], 100.0, "2일 후보는 000020(5)과 000040(4) 둘");
}
