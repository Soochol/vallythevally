#[derive(Debug, Clone, Copy)]
pub struct CrossInput<'a> {
    pub code: &'a str,
    pub days: &'a [u32],
    pub volume: &'a [f64],
    pub values: &'a [f64],
    pub eligible: Option<&'a [bool]>,
}

struct Candidate<'a> {
    stock: usize,
    at: usize,
    value: f64,
    code: &'a str,
}

fn each_day<'a>(inputs: &[CrossInput<'a>], mut visit: impl FnMut(&mut Vec<Candidate<'a>>)) {
    let mut cursor = vec![0usize; inputs.len()];
    let mut today: Vec<Candidate<'a>> = Vec::with_capacity(inputs.len());
    loop {
        let next = inputs.iter().zip(&cursor).filter_map(|(input, &at)| input.days.get(at).copied()).min();
        let Some(day) = next else { break };
        today.clear();
        for (stock, input) in inputs.iter().enumerate() {
            let at = cursor[stock];
            if input.days.get(at) != Some(&day) {
                continue;
            }
            cursor[stock] += 1;
            let value = input.values[at];
            let traded = input.volume[at] > 0.0;
            let allowed = input.eligible.is_none_or(|e| e[at]);
            if traded && allowed && value.is_finite() {
                today.push(Candidate { stock, at, value, code: input.code });
            }
        }
        today.sort_by(|a, b| b.value.total_cmp(&a.value).then_with(|| a.code.cmp(b.code)));
        visit(&mut today);
    }
}

pub fn rank_top(inputs: &[CrossInput], n: usize) -> Vec<Vec<bool>> {
    let mut out: Vec<Vec<bool>> = inputs.iter().map(|i| vec![false; i.days.len()]).collect();
    each_day(inputs, |today| {
        for candidate in today.iter().take(n) {
            out[candidate.stock][candidate.at] = true;
        }
    });
    out
}

pub fn rank_pct(inputs: &[CrossInput]) -> Vec<Vec<f64>> {
    let mut out: Vec<Vec<f64>> = inputs.iter().map(|i| vec![f64::NAN; i.days.len()]).collect();
    each_day(inputs, |today| {
        let last = today.len().saturating_sub(1);
        for (k, candidate) in today.iter().enumerate() {
            out[candidate.stock][candidate.at] = if last == 0 { 100.0 } else { 100.0 * (last - k) as f64 / last as f64 };
        }
    });
    out
}
