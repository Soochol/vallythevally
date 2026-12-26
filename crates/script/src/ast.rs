use crate::diagnostic::Span;

#[derive(Debug, Clone, PartialEq)]
pub struct Module {
    pub body: Vec<Stmt>,
    pub trailing: Vec<Trivia>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Trivia {
    Blank,
    Comment(String),
}

#[derive(Debug, Clone, PartialEq)]
pub struct Stmt {
    pub kind: StmtKind,
    pub span: Span,
    pub leading: Vec<Trivia>,
    pub comment: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum StmtKind {
    Assign { target: Ident, value: Expr },
    Update { target: Ident, op: BinaryOp, value: Expr },
    Unpack { targets: Vec<Ident>, values: Vec<Expr> },
    Expr(Expr),
    Def(Def),
    Return(Expr),
    For { var: Ident, iter: Expr, body: Vec<Stmt> },
    If { branches: Vec<Branch>, otherwise: Option<Vec<Stmt>> },
}

impl Stmt {
    pub fn targets(&self) -> &[Ident] {
        match &self.kind {
            StmtKind::Assign { target, .. } | StmtKind::Update { target, .. } | StmtKind::For { var: target, .. } => std::slice::from_ref(target),
            StmtKind::Unpack { targets, .. } => targets,
            StmtKind::Expr(_) | StmtKind::Def(_) | StmtKind::Return(_) | StmtKind::If { .. } => &[],
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Branch {
    pub test: Expr,
    pub body: Vec<Stmt>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Def {
    pub name: Ident,
    pub params: Vec<DefParam>,
    pub body: Vec<Stmt>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct DefParam {
    pub name: Ident,
    pub default: Option<Expr>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Ident {
    pub name: String,
    pub span: Span,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Expr {
    pub kind: ExprKind,
    pub span: Span,
    pub(crate) depth: u16,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum UnaryOp {
    Neg,
    Pos,
    Not,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum BinaryOp {
    Add,
    Sub,
    Mul,
    Div,
    FloorDiv,
    Mod,
    Pow,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum LogicOp {
    And,
    Or,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum CompareOp {
    Lt,
    Le,
    Gt,
    Ge,
    Eq,
    Ne,
}

#[derive(Debug, Clone, PartialEq)]
pub enum ExprKind {
    Number { value: f64, text: String },
    Str { value: String, text: String },
    Bool(bool),
    Name(String),
    Paren(Box<Expr>),
    Unary { op: UnaryOp, operand: Box<Expr> },
    Binary { op: BinaryOp, left: Box<Expr>, right: Box<Expr> },
    Logic { op: LogicOp, left: Box<Expr>, right: Box<Expr> },
    Compare { left: Box<Expr>, rest: Vec<(CompareOp, Expr)> },
    Conditional { then: Box<Expr>, test: Box<Expr>, otherwise: Box<Expr> },
    Call { callee: Box<Expr>, args: Vec<Arg> },
    Attribute { value: Box<Expr>, name: Ident },
    Subscript { value: Box<Expr>, index: Box<Expr> },
}

#[derive(Debug, Clone, PartialEq)]
pub struct Arg {
    pub name: Option<Ident>,
    pub value: Expr,
}

impl Expr {
    pub(crate) fn new(kind: ExprKind, span: Span) -> Self {
        let children = match &kind {
            ExprKind::Number { .. } | ExprKind::Str { .. } | ExprKind::Bool(_) | ExprKind::Name(_) => 0,
            ExprKind::Paren(inner) | ExprKind::Unary { operand: inner, .. } | ExprKind::Attribute { value: inner, .. } => inner.depth,
            ExprKind::Binary { left, right, .. } | ExprKind::Logic { left, right, .. } => left.depth.max(right.depth),
            ExprKind::Compare { left, rest } => rest.iter().map(|(_, e)| e.depth).fold(left.depth, u16::max),
            ExprKind::Conditional { then, test, otherwise } => then.depth.max(test.depth).max(otherwise.depth),
            ExprKind::Call { callee, args } => args.iter().map(|a| a.value.depth).fold(callee.depth, u16::max),
            ExprKind::Subscript { value, index } => value.depth.max(index.depth),
        };
        Expr { kind, span, depth: children.saturating_add(1) }
    }

    pub fn depth(&self) -> u16 {
        self.depth
    }
}

impl UnaryOp {
    pub fn symbol(self) -> &'static str {
        match self {
            UnaryOp::Neg => "-",
            UnaryOp::Pos => "+",
            UnaryOp::Not => "not",
        }
    }
}

impl BinaryOp {
    pub fn symbol(self) -> &'static str {
        match self {
            BinaryOp::Add => "+",
            BinaryOp::Sub => "-",
            BinaryOp::Mul => "*",
            BinaryOp::Div => "/",
            BinaryOp::FloorDiv => "//",
            BinaryOp::Mod => "%",
            BinaryOp::Pow => "**",
        }
    }
}

impl LogicOp {
    pub fn symbol(self) -> &'static str {
        match self {
            LogicOp::And => "and",
            LogicOp::Or => "or",
        }
    }
}

impl CompareOp {
    pub fn symbol(self) -> &'static str {
        match self {
            CompareOp::Lt => "<",
            CompareOp::Le => "<=",
            CompareOp::Gt => ">",
            CompareOp::Ge => ">=",
            CompareOp::Eq => "==",
            CompareOp::Ne => "!=",
        }
    }
}
