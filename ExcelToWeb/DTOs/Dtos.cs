namespace ExcelToWeb.DTOs;

// ===== 认证相关 DTO =====

public class LoginRequest
{
    public string Username { get; set; } = string.Empty;
    public string Password { get; set; } = string.Empty;
}

public class RegisterRequest
{
    public string Username { get; set; } = string.Empty;
    public string Password { get; set; } = string.Empty;
    public string ConfirmPassword { get; set; } = string.Empty;
}

public class AuthResponse
{
    public int Id { get; set; }
    public string Username { get; set; } = string.Empty;
    public string Token { get; set; } = string.Empty;

    /// <summary>刷新令牌（长效、落库可吊销）。登录 / 刷新时下发，前端保存用于静默续期</summary>
    public string RefreshToken { get; set; } = string.Empty;

    /// <summary>会话族标识。前端保存后用于在会话列表里标记「当前会话」</summary>
    public string FamilyId { get; set; } = string.Empty;

    /// <summary>
    /// 账号类型：local = 本地账号密码，windows = Windows 集成身份验证自动建档。
    /// 设置页的「账号类型 / 密码状态」直接展示这个字段，前端不再靠用户名格式猜。
    /// </summary>
    public string AuthType { get; set; } = "local";

    /// <summary>是否设置了本地密码（Windows 自动建档的账号为 false，不能用密码登录）</summary>
    public bool HasPassword { get; set; }

    /// <summary>当前账号的角色（Admin / Editor / Viewer），设置页「账号」分区展示</summary>
    public string Role { get; set; } = string.Empty;

    /// <summary>
    /// 该角色拥有的权限码（table:read / table:write / ...）。前端据此隐藏不能用的入口，
    /// 但服务端仍逐个接口强制校验——前端隐藏只是体验，不是安全边界。
    /// </summary>
    public List<string> Permissions { get; set; } = [];
}

/// <summary>刷新令牌请求：用长效令牌换取新的 access + refresh 对（轮换）</summary>
public class RefreshTokenRequest
{
    public string RefreshToken { get; set; } = string.Empty;
}

/// <summary>修改密码请求（需登录，且校验原密码）</summary>
public class ChangePasswordRequest
{
    public string OldPassword { get; set; } = string.Empty;
    public string NewPassword { get; set; } = string.Empty;
    public string ConfirmPassword { get; set; } = string.Empty;
}

// ===== Excel 相关 DTO =====

public class SaveRequest
{
    public int TableId { get; set; }

    /// <summary>整表替换的数据行。空数组默认被拒（见 RowPayloadGuard），避免误清空</summary>
    public List<Dictionary<string, object>> Rows { get; set; } = new();

    /// <summary>
    /// 允许用空行集覆盖表格，等价于「清空全部数据」。
    /// 只有用户在界面上明确确认过清空才会带 true。默认 false 是关键：
    /// 取数失败 / 渲染异常时前端手里可能一行都没有，那时点保存不该把整张表删掉。
    /// </summary>
    public bool AllowEmpty { get; set; }
}

public class UploadResult
{
    public int TableId { get; set; }
    public string TableName { get; set; } = string.Empty;
    public List<string> Headers { get; set; } = new();
    public List<Dictionary<string, object>> Rows { get; set; } = new();

    /// <summary>数据来源的工作表名（多工作表文件导入时告知用户用的是哪张）</summary>
    public string SheetName { get; set; } = string.Empty;

    /// <summary>
    /// 导入时记录下来的合并区域个数。数据已铺平入库，这个数字用来告诉用户「导出时会还原
    /// 成什么样」—— 否则合并信息就是一层完全看不见的状态。
    /// </summary>
    public int MergeCount { get; set; }
}

/// <summary>工作表概要，供「多工作表时选一张导入」的弹窗展示</summary>
public class SheetInfoDto
{
    /// <summary>0 基序号，导入时原样回传</summary>
    public int Index { get; set; }

    public string Name { get; set; } = string.Empty;

    /// <summary>工作表实际行数（含表头行）</summary>
    public int RowCount { get; set; }

    public int ColumnCount { get; set; }

    /// <summary>是否有可导入的数据（至少 1 行表头 + 1 行数据）</summary>
    public bool HasData { get; set; }
}

public class TableInfoDto
{
    public int Id { get; set; }
    public string TableName { get; set; } = string.Empty;
    public List<string> Headers { get; set; } = new();
    public DateTime CreatedAt { get; set; }
    public DateTime UpdatedAt { get; set; }

    /// <summary>是否已开启每日自动导出（表格管理页据此渲染开关）</summary>
    public bool AutoExportEnabled { get; set; }
}

public class TableDataDto
{
    public int TableId { get; set; }
    public string TableName { get; set; } = string.Empty;
    public List<string> Headers { get; set; } = new();
    public List<Dictionary<string, object>> Rows { get; set; } = new();

    /// <summary>列视图元数据（列名 -> { width, hidden }），随数据一起返回，前端少一次请求</summary>
    public Dictionary<string, ColumnMetaDto> ColumnMeta { get; set; } = new();
}

/// <summary>
/// 保存（整表替换）的返回。除了「存了几条」，还把**保存后的行**原样带回去：
/// 前端直接用它替换 currentRows，不必再 GET 一次整表 —— 大表上那是第二次全量往返。
///
/// Rows 里的每行带两样客户端需要、但库里不存的东西：
///   · 新的行主键（见 RowPayloadGuard.RowIdKey）—— 整表替换后 id 会重新分配，下次保存靠它对回原行
///   · 重算过的计算列值 —— 值不落库，只在内存里算，回读和数据一起下发的那个口径一致
/// </summary>
public class SaveTableDataDto
{
    /// <summary>本次实际落库的行数</summary>
    public int Saved { get; set; }

    /// <summary>保存后的行（含行主键与计算列值），前端直接替换本地数据</summary>
    public List<Dictionary<string, object>> Rows { get; set; } = new();

    /// <summary>表格的更新时间（UTC），前端用它刷新页头「最后保存」</summary>
    public DateTime UpdatedAt { get; set; }
}

/// <summary>
/// 单列的视图元数据。只保存用户显式调整过的偏好（列宽 / 隐藏 / 单元格格式），以及计算列的公式。
/// 列的数据类型（数字 / 日期 / 文本）在导出时按数据实时推断，不落库。
/// </summary>
public class ColumnMetaDto
{
    /// <summary>列宽（px）。null 表示自动</summary>
    public int? Width { get; set; }

    /// <summary>是否隐藏该列</summary>
    public bool Hidden { get; set; }

    /// <summary>
    /// 计算列的公式原文；null / 空表示这是一列普通列。
    /// 列的值不落库，每次读取时按这个公式实时算（见 ComputedColumnService），
    /// 所以不存在「算好的值和源数据对不上」的可能。
    /// </summary>
    public string? Expr { get; set; }

    /// <summary>列级对齐：left / center / right。null 表示默认（左对齐）</summary>
    public string? Align { get; set; }

    /// <summary>列级字号（px）：12 小 / 13 标准 / 15 大。null 表示默认字号</summary>
    public int? FontSize { get; set; }

    /// <summary>
    /// 列级数字格式：general / thousand / decimal2 / percent。null 表示常规（原样显示）。
    /// 它只影响**显示与导出**，不改 DataJson 里的原值 —— 否则编辑一次就会把
    /// 「1,234.50」这种带格式的串写回库里，再也算不了数。
    /// </summary>
    public string? NumberFormat { get; set; }

    /// <summary>是否自动换行：长文本折行显示，行高随内容变化</summary>
    public bool Wrap { get; set; }
}

/// <summary>
/// 设置 / 清空某列的计算公式。formula 传空串表示把该列退回普通可编辑列。
/// </summary>
public class SaveFormulaRequest
{
    public int TableId { get; set; }

    public string ColumnName { get; set; } = string.Empty;

    /// <summary>表达式原文，语法见 FormulaEngine</summary>
    public string Formula { get; set; } = string.Empty;
}

/// <summary>
/// 透视汇总请求：按 RowField 分组、ColField 展开，对 ValueField 做 Agg 聚合。
/// 两个维度字段都可以留空（留空 = 该维度不分组，只有一行 / 一列）。
/// </summary>
public class PivotRequest
{
    public int TableId { get; set; }

    /// <summary>行维度字段（列名）</summary>
    public string RowField { get; set; } = string.Empty;

    /// <summary>列维度字段（列名）；留空表示只有「合计」一列</summary>
    public string ColField { get; set; } = string.Empty;

    /// <summary>值字段（列名）</summary>
    public string ValueField { get; set; } = string.Empty;

    /// <summary>聚合方式：sum / count / avg / max / min</summary>
    public string Agg { get; set; } = "sum";
}

/// <summary>
/// 透视汇总结果。行 / 列 / 格全部是字符串，前端拿到直接渲染，不再二次计算 ——
/// 预览与导出的数字必须一模一样，唯一的办法就是只有一份计算（服务端这份）。
/// </summary>
public class PivotResultDto
{
    public List<string> RowKeys { get; set; } = new();
    public List<string> ColKeys { get; set; } = new();

    /// <summary>Cells[rowIndex][colIndex]，空串表示该组合没有数据（不是 0）</summary>
    public List<List<string>> Cells { get; set; } = new();

    /// <summary>每行的合计（该行所有列加总 / 该行原始数据的聚合）</summary>
    public List<string> RowTotals { get; set; } = new();

    /// <summary>每列的合计</summary>
    public List<string> ColTotals { get; set; } = new();

    /// <summary>总计</summary>
    public string GrandTotal { get; set; } = string.Empty;

    /// <summary>参与统计的原始行数（前端用来显示「基于全部 N 行」）</summary>
    public int SourceRows { get; set; }

    /// <summary>结果表头用的展示文案，例如「求和(数量)」</summary>
    public string ValueLabel { get; set; } = string.Empty;
}
/// <summary>整表列元数据保存请求：列名 -> 元数据</summary>
public class SaveColumnMetaRequest
{
    public int TableId { get; set; }
    public Dictionary<string, ColumnMetaDto> Meta { get; set; } = new();
}

public class RenameTableRequest
{
    public int TableId { get; set; }
    public string TableName { get; set; } = string.Empty;
}

public class DuplicateTableRequest
{
    public int TableId { get; set; }
}

/// <summary>
/// 列结构重命名条目：把指定列在所有数据行里的键改名为新名（保留数据）。
/// </summary>
public class ColumnRenameItem
{
    public string OldName { get; set; } = string.Empty;
    public string NewName { get; set; } = string.Empty;
}

/// <summary>
/// 整列结构更新请求：一次性表达「最终列名顺序 + 重命名 + （隐含的）增/删」。
/// 服务端从「旧的列集合」与「headers」做集合差即可推出 dropped/added，
/// 调用方不必再单传 droppedColumns，避免请求字段太多相互矛盾。
/// </summary>
public class UpdateHeadersRequest
{
    public int TableId { get; set; }

    /// <summary>最终列名（顺序就是新顺序）</summary>
    public List<string> Headers { get; set; } = new();

    /// <summary>可选：把数据从 oldName 复制到 newName（不传视为直接 dropped + added）</summary>
    public List<ColumnRenameItem> Renames { get; set; } = new();
}

/// <summary>审计中心条目：审计日志字段 + 所属表名（跨表时间线展示用）</summary>
public class AuditLogItemDto
{
    public int Id { get; set; }
    public int TableId { get; set; }
    public string TableName { get; set; } = string.Empty;
    public string Action { get; set; } = string.Empty;
    public int RowIndex { get; set; }
    public string ColumnName { get; set; } = string.Empty;
    public string OldValue { get; set; } = string.Empty;
    public string NewValue { get; set; } = string.Empty;
    public string UserName { get; set; } = string.Empty;
    public DateTime CreatedAt { get; set; }
}

/// <summary>回收站条目：已软删除表格的概要（功能 9）</summary>
public class TrashItemDto
{
    public int Id { get; set; }
    public string TableName { get; set; } = string.Empty;

    /// <summary>回收站里的数据行数（恢复前让用户知道里面有多少数据）</summary>
    public int RowCount { get; set; }

    /// <summary>删除时间（UTC）。超过保留期（见 TrashPolicyDto）后由后台任务物理清除</summary>
    public DateTime DeletedAt { get; set; }
}

/// <summary>
/// 回收站保留策略。保留天数由服务端下发，前端不再自己写一份常量 ——
/// 之前两边各硬编码一个 30，改配置时只改得动一处，「还有 N 天清除」和真实清理时间必然漂移。
/// </summary>
public class TrashPolicyDto
{
    public int RetentionDays { get; set; }
}

// ===== 定时导出（Hangfire） =====

/// <summary>一份定时导出的产物</summary>
public class ExportSnapshotDto
{
    public int Id { get; set; }
    public int TableId { get; set; }
    public string TableName { get; set; } = string.Empty;
    public string FileName { get; set; } = string.Empty;
    public long SizeBytes { get; set; }
    public int RowCount { get; set; }
    public DateTime CreatedAt { get; set; }
}

/// <summary>开启 / 关闭某张表的每日自动导出</summary>
public class AutoExportRequest
{
    public bool Enabled { get; set; }
}

// ===== 成员管理（RBAC） =====

/// <summary>成员条目：设置页「成员」分区一行一个账号</summary>
public class MemberDto
{
    public int Id { get; set; }
    public string Username { get; set; } = string.Empty;

    /// <summary>角色名（Admin / Editor / Viewer），前端拿它做下拉选中</summary>
    public string Role { get; set; } = string.Empty;

    /// <summary>角色中文名，列表直接展示，省得前端再维护一份映射</summary>
    public string RoleLabel { get; set; } = string.Empty;

    public DateTime CreatedAt { get; set; }
    public DateTime? LastLoginAt { get; set; }

    /// <summary>是否当前登录账号：自己的角色不允许改（避免误操作把自己锁在门外）</summary>
    public bool IsSelf { get; set; }
}

/// <summary>修改成员角色</summary>
public class UpdateRoleRequest
{
    public string Role { get; set; } = string.Empty;
}

/// <summary>
/// 预置成员（管理员用）：只创建 Windows 账号，不设密码。
/// 这类账号只能通过 Windows 集成认证进入，无法走密码登录。
/// </summary>
public class CreateMemberRequest
{
    /// <summary>Windows 身份，形如 DOMAIN\user 或 MACHINE\user（原样保存，登录时逐字比对）</summary>
    public string Username { get; set; } = string.Empty;

    /// <summary>角色名（Admin / Editor / Viewer）</summary>
    public string Role { get; set; } = string.Empty;
}
