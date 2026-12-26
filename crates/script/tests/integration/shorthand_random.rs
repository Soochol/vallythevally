use crate::shorthand::{chart, daily, server};
use crate::support::bars::{Rng, Synthetic, assert_exact};
use crate::support::with_buy;

const PROGRAMS: u64 = 1_200;
const BARS: usize = 60;
const NAMES: [&str; 3] = ["a", "b", "c"];
const SERIES: [&str; 5] = ["close", "open", "high", "low", "volume"];

#[derive(Default)]
struct Used {
    subscript_in_branch: bool,
    update_in_branch: bool,
    unpack_in_branch: bool,
    nested_if: bool,
    elif: bool,
    subscript_in_update: bool,
}

struct Generator {
    rng: Rng,
    short: String,
    long: String,
    temporaries: usize,
    branches: usize,
    used: Used,
}

impl Generator {
    fn below(&mut self, n: u64) -> u64 {
        self.rng.next() % n
    }

    fn name(&mut self) -> &'static str {
        NAMES[self.below(3) as usize]
    }

    fn fresh(&mut self) -> String {
        self.temporaries += 1;
        format!("t{}", self.temporaries)
    }

    fn line(out: &mut String, indent: usize, text: &str) {
        out.push_str(&"    ".repeat(indent));
        out.push_str(text);
        out.push('\n');
    }

    fn lagged(&mut self, short: String, long: String) -> (String, String) {
        self.used.subscript_in_branch |= self.branches > 0;
        let n = self.below(3);
        (format!("({short})[{n}]"), format!("shift({long}, {n})"))
    }

    fn value(&mut self, depth: usize) -> (String, String) {
        let leaf = depth == 0 || self.below(3) == 0;
        if leaf {
            let text = match self.below(4) {
                0 => SERIES[self.below(5) as usize].to_string(),
                1 => (self.below(5) + 1).to_string(),
                _ => self.name().to_string(),
            };
            return (text.clone(), text);
        }
        let (a, b) = self.value(depth - 1);
        match self.below(6) {
            0 | 1 => self.lagged(a, b),
            2 => {
                let (c, d) = self.value(depth - 1);
                let op = ["+", "-"][self.below(2) as usize];
                (format!("({a} {op} {c})"), format!("({b} {op} {d})"))
            }
            3 => {
                let (c, d) = self.value(depth - 1);
                let (e, f) = self.value(depth - 1);
                let pick = ["min", "max"][self.below(2) as usize];
                (format!("{pick}({a}, {c}, {e})"), format!("{pick}({pick}({b}, {d}), {f})"))
            }
            4 => {
                let (test, expanded) = self.test(depth - 1);
                let (c, d) = self.value(depth - 1);
                (format!("({a} if {test} else {c})"), format!("({b} if {expanded} else {d})"))
            }
            _ => (format!("sma({a}, 3)"), format!("sma({b}, 3)")),
        }
    }

    fn test(&mut self, depth: usize) -> (String, String) {
        let (a, b) = self.value(depth);
        let (c, d) = if self.below(2) == 0 {
            let text = SERIES[self.below(4) as usize].to_string();
            self.lagged(text.clone(), text)
        } else {
            self.value(depth)
        };
        let op = [">", "<", ">=", "<="][self.below(4) as usize];
        (format!("{a} {op} {c}"), format!("{b} {op} {d}"))
    }

    fn assignment(&mut self, indent: usize) {
        let name = self.name();
        match self.below(4) {
            0 => {
                let (short, long) = self.value(2);
                Self::line(&mut self.short, indent, &format!("{name} = {short}"));
                Self::line(&mut self.long, 0, &format!("{name} = {long}"));
            }
            1 => {
                let other = self.name();
                let ((a, b), (c, d)) = (self.value(2), self.value(2));
                self.used.unpack_in_branch |= self.branches > 0;
                let (first, second) = (self.fresh(), self.fresh());
                Self::line(&mut self.short, indent, &format!("{name}, {other} = {a}, {c}"));
                Self::line(&mut self.long, 0, &format!("{first} = {b}"));
                Self::line(&mut self.long, 0, &format!("{second} = {d}"));
                Self::line(&mut self.long, 0, &format!("{name} = {first}"));
                Self::line(&mut self.long, 0, &format!("{other} = {second}"));
            }
            _ => {
                let before = self.used.subscript_in_branch;
                let branches = self.branches;
                self.branches = 1;
                self.used.subscript_in_branch = false;
                let (short, long) = self.value(2);
                self.used.subscript_in_update |= self.used.subscript_in_branch;
                self.branches = branches;
                self.used.subscript_in_branch = before || (branches > 0 && self.used.subscript_in_branch);
                self.used.update_in_branch |= branches > 0;
                let op = ["+", "-", "*"][self.below(3) as usize];
                Self::line(&mut self.short, indent, &format!("{name} {op}= {short}"));
                Self::line(&mut self.long, 0, &format!("{name} = {name} {op} ({long})"));
            }
        }
    }

    fn block(&mut self, indent: usize, depth: usize) {
        for _ in 0..=self.below(2) {
            if depth > 0 && self.below(3) == 0 {
                self.branch(indent, depth - 1);
            } else {
                self.assignment(indent);
            }
        }
    }

    fn branch(&mut self, indent: usize, depth: usize) {
        self.used.nested_if |= self.branches > 0;
        let arms = 1 + self.below(3) as usize;
        self.used.elif |= arms > 1;
        let has_else = self.below(2) == 0;
        let mut tests = Vec::new();
        let mut conditions = Vec::new();
        for _ in 0..arms {
            let (short, long) = self.test(1);
            let held = self.fresh();
            Self::line(&mut self.long, 0, &format!("{held} = {long}"));
            tests.push(short);
            conditions.push(held);
        }
        let base = NAMES.map(|name| {
            let held = self.fresh();
            Self::line(&mut self.long, 0, &format!("{held} = {name}"));
            held
        });
        let mut outcomes = Vec::new();
        self.branches += 1;
        for arm in 0..arms + usize::from(has_else) {
            let header = match arm {
                0 => format!("if {}:", tests[0]),
                at if at < arms => format!("elif {}:", tests[at]),
                _ => "else:".to_string(),
            };
            Self::line(&mut self.short, indent, &header);
            for (name, held) in NAMES.iter().zip(&base) {
                Self::line(&mut self.long, 0, &format!("{name} = {held}"));
            }
            self.block(indent + 1, depth);
            outcomes.push(NAMES.map(|name| {
                let held = self.fresh();
                Self::line(&mut self.long, 0, &format!("{held} = {name}"));
                held
            }));
        }
        self.branches -= 1;
        for (at, name) in NAMES.iter().enumerate() {
            let otherwise = if has_else { &outcomes[arms][at] } else { &base[at] };
            let chain: String = (0..arms).map(|arm| format!("{} if {} else ", outcomes[arm][at], conditions[arm])).collect();
            Self::line(&mut self.long, 0, &format!("{name} = {chain}{otherwise}"));
        }
    }

    fn program(seed: u64) -> Generator {
        let start = "a = close\nb = open\nc = high - low\n";
        let mut generator = Generator { rng: Rng(seed.wrapping_mul(0x9e37_79b9_7f4a_7c15) | 1), short: start.to_string(), long: start.to_string(), temporaries: 0, branches: 0, used: Used::default() };
        generator.assignment(0);
        generator.branch(0, 1);
        generator.assignment(0);
        let outputs = "plot(a, \"a\")\nplot(b, \"b\")\nplot(c, \"c\")\n";
        generator.short.push_str(outputs);
        generator.long.push_str(outputs);
        generator
    }
}

fn assert_same(seed: u64, short: &str, ours: &[Vec<f64>], theirs: &[Vec<f64>]) {
    assert_eq!(ours.len(), theirs.len(), "씨앗 {seed}\n{short}");
    for (ours, theirs) in ours.iter().zip(theirs) {
        assert_exact(&format!("씨앗 {seed}\n{short}"), ours, theirs);
    }
}

#[test]
fn random_nests_of_subscripts_assignments_and_per_bar_ifs_match_the_written_out_code() {
    let full = daily();
    let bars = Synthetic { t: full.t[..BARS].to_vec(), open: full.open[..BARS].to_vec(), high: full.high[..BARS].to_vec(), low: full.low[..BARS].to_vec(), close: full.close[..BARS].to_vec(), volume: full.volume[..BARS].to_vec(), value: full.value[..BARS].to_vec() };
    let (mut overlapped, mut with_values, mut nested, mut elif, mut unpacked, mut lagged_updates) = (0, 0, 0, 0, 0, 0);
    for seed in 1..=PROGRAMS {
        let made = Generator::program(seed);
        let drawn = chart(&made.short, &bars);
        assert_same(seed, &made.short, &drawn, &chart(&made.long, &bars));
        let formatted = script::format(&made.short).unwrap();
        assert_eq!(script::format(&formatted).unwrap(), formatted, "씨앗 {seed}");
        assert_same(seed, &formatted, &drawn, &chart(&formatted, &bars));
        assert_same(seed, &made.short, &server(&with_buy(&made.short), &bars), &server(&with_buy(&made.long), &bars));
        with_values += u32::from(drawn.iter().any(|line| {
            let mut finite = line.iter().filter(|v| v.is_finite());
            finite.next().is_some_and(|first| finite.any(|v| v != first))
        }));
        overlapped += u32::from(made.used.subscript_in_branch && made.used.update_in_branch);
        nested += u32::from(made.used.nested_if);
        elif += u32::from(made.used.elif);
        unpacked += u32::from(made.used.unpack_in_branch);
        lagged_updates += u32::from(made.used.subscript_in_update);
    }
    println!("프로그램 {PROGRAMS}개: 첨자·대입 연산·봉마다 if가 겹침 {overlapped}, 변하는 유한값 {with_values}, 겹친 if {nested}, elif {elif}, 갈래 안 여러 대상 대입 {unpacked}, 첨자를 담은 대입 연산 {lagged_updates}");
    assert!(overlapped >= 800, "{overlapped}");
    assert!(with_values >= 1_100, "{with_values}");
    assert!(nested >= 400 && elif >= 600 && unpacked >= 400 && lagged_updates >= 400, "{nested} {elif} {unpacked} {lagged_updates}");
}
