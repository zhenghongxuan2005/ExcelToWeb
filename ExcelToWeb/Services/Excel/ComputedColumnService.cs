using ExcelToWeb.DTOs;
using ExcelToWeb.Models;

namespace ExcelToWeb.Services.Excel;

/// <summary>
/// 计算列：列的值**不落库**，每次读取时按公式实时算出来。
///
/// 为什么是「实时算」而不是「保存时算好写进 DataJson」：
///   · 写进去就有两份数据，改了源列却忘了重算，页面上就会长期显示过期数字
///   · 实时算只有一个真源（源列），永远不可能对不上
/// 代价是每次读取多花一点 CPU（每行每列一次树遍历），换来的是「不可能漂移」。
///
/// 由此推出两条必须遵守的规则：
///   · 读取时 Apply —— 查询数据、导出 xlsx / CSV 都要算
///   · 保存时 Strip —— 客户端回传的行里带着算出来的值，落库前必须抹掉，
///     否则计算列的值会顺着「保存」混进 DataJson，上面说的漂移就又回来了
/// </summary>
public class ComputedColumnService
{
    /// <summary>一张表最多多少个计算列。纯粹防呆：加满公式会把每次读取拖慢。</summary>
    public const int MaxComputedColumns = 20;

    private readonly TableRepository _repository;

    public ComputedColumnService(TableRepository repository) => _repository = repository;

    // ================================================================
    // 读取时计算
    // ================================================================

    /// <summary>
    /// 把计算列的值填进每一行（只改内存里的字典，不落库）。
    /// 某个公式解析不了时该列写 #ERROR!：宁可在页面上明晃晃地报错，
    /// 也不要留一片空白让人以为「这列本来就没数据」。
    /// </summary>
    public static void Apply(
        IReadOnlyList<string> headers,
        Dictionary<string, ColumnMetaDto>? meta,
        List<Dictionary<string, object>>? rows)
    {
        if (rows == null || rows.Count == 0) return;

        var plans = Compile(headers, meta);
        if (plans.Count == 0) return;

        foreach (var row in rows)
        {
            // 每行只建一个取值闭包，而不是每个计算列各建一个
            string? Lookup(string column) => row.TryGetValue(column, out var v) ? v?.ToString() : null;

            foreach (var plan in plans) row[plan.Name] = plan.Run(Lookup);
        }
    }

    /// <summary>落库前抹掉计算列：它们的值是按公式算出来的，不该进 DataJson。</summary>
    public static void Strip(
        Dictionary<string, ColumnMetaDto>? meta,
        List<Dictionary<string, object>>? rows)
    {
        if (rows == null || rows.Count == 0) return;

        var computed = ComputedNames(meta);
        if (computed.Count == 0) return;

        foreach (var row in rows)
        {
            foreach (var name in computed) row.Remove(name);
        }
    }

    /// <summary>
    /// 落库前把「计算列在库里的原值」按行主键补回来。
    ///
    /// 修的是保存路径上一个会静默丢数据的缺口：用户给已有列（比如「数量」）设了公式，
    /// 读出来显示的是算好的值；保存时 Strip 会把这一列的键整个删掉 —— 而保存是整表替换，
    /// 「该列在库里的原值」也跟着一起没了，取消公式后整列空白。
    /// Strip 本身没问题（算出来的值绝不能落库），缺的是「旧值还在，别扔」这一步。
    ///
    /// 只按行主键匹配，绝不按行下标：前端可以增删行，下标一错位就会把 A 行的值写到 B 行，
    /// 属于静默错位，比留空更难查。新增行没有主键 → 该列保持无值（它本来也没有历史数据）。
    /// </summary>
    public static void RestoreComputedOriginals(
        Dictionary<string, ColumnMetaDto>? meta,
        List<Dictionary<string, object>>? rows,
        IReadOnlyList<(int Id, Dictionary<string, object> Data)>? previousRows)
    {
        if (rows == null || rows.Count == 0) return;

        var computed = ComputedNames(meta);
        if (computed.Count == 0 || previousRows == null || previousRows.Count == 0) return;

        // 主键 → 旧行。行数过万时也只是多一份引用，不复制行内容
        var previous = new Dictionary<int, Dictionary<string, object>>(previousRows.Count);
        foreach (var item in previousRows) previous[item.Id] = item.Data;

        foreach (var row in rows)
        {
            var id = RowPayloadGuard.RowIdOf(row);
            if (id == null || !previous.TryGetValue(id.Value, out var old)) continue;

            foreach (var name in computed)
            {
                // 有原值就还原；公式是给「新列」设的时候旧行本来就没这一列，保持没有
                if (old.TryGetValue(name, out var value)) row[name] = value;
                else row.Remove(name);
            }
        }
    }

    /// <summary>列名是否是计算列（有公式即算）</summary>
    public static bool IsComputed(Dictionary<string, ColumnMetaDto>? meta, string column) =>
        meta != null && meta.TryGetValue(column, out var item) && !string.IsNullOrEmpty(item?.Expr);

    /// <summary>取某列的公式原文；不是计算列返回 null</summary>
    public static string? FormulaOf(Dictionary<string, ColumnMetaDto>? meta, string column) =>
        IsComputed(meta, column) ? meta![column].Expr : null;

    /// <summary>全表计算列的列名（顺序稳定：按元数据里的书写顺序）</summary>
    public static List<string> ComputedNames(Dictionary<string, ColumnMetaDto>? meta)
    {
        if (meta == null) return new List<string>();

        return meta.Where(p => !string.IsNullOrEmpty(p.Value?.Expr))
                   .Select(p => p.Key)
                   .ToList();
    }

    /// <summary>
    /// 把列元数据编译成「按依赖顺序排列」的求值计划。
    ///
    /// 为什么必须排序：计算列可以引用另一个计算列（A = B*2，B = X+1）。
    /// 旧实现直接按 Dictionary 的迭代顺序执行，而那个顺序取决于 ColumnMetaJson 里键的书写顺序 ——
    /// A 排在 B 前面时，A 读到的是还没算出来的 B（空串），于是**静默算出错值**，
    /// 页面上既不报错也不提示。这里改成先建依赖图、拓扑排序，再按序求值。
    ///
    /// 成环（A = B+1 且 B = A+1，或 A = A+1）时：不成环的列照常算，
    /// 环上的列（以及依赖环的列）整列标 #CIRCULAR!。给一个看着正常的错值比报错更糟。
    /// </summary>
    private static List<Plan> Compile(IReadOnlyList<string> headers, Dictionary<string, ColumnMetaDto>? meta)
    {
        if (meta == null) return new List<Plan>();

        var known = new HashSet<string>(headers, StringComparer.Ordinal);

        // 1) 收集「有公式、且列还在」的计算列
        var parsed = new Dictionary<string, Plan>(StringComparer.Ordinal);
        foreach (var pair in meta)
        {
            if (string.IsNullOrEmpty(pair.Value?.Expr)) continue;
            if (!known.Contains(pair.Key)) continue;   // 元数据里残留的已删列，跳过

            FormulaEngine.TryParse(pair.Value!.Expr!, out var node, out _);
            parsed[pair.Key] = new Plan(pair.Key, node);
        }
        if (parsed.Count == 0) return new List<Plan>();

        // 2) 依赖边只取「计算列 -> 计算列」；引用普通列不算依赖（那些值本来就在行里）
        var dependents = new Dictionary<string, List<string>>(StringComparer.Ordinal);
        var indegree = new Dictionary<string, int>(StringComparer.Ordinal);
        foreach (var name in parsed.Keys)
        {
            dependents[name] = new List<string>();
            indegree[name] = 0;
        }

        foreach (var pair in parsed)
        {
            if (pair.Value.Node == null) continue;      // 语法错的公式没有可分析的依赖
            foreach (var refCol in FormulaEngine.CollectColumns(pair.Value.Node))
            {
                if (!parsed.ContainsKey(refCol)) continue;
                // 同一条公式里重复引用同一列只算一条边，否则入度会被多减
                if (dependents[refCol].Contains(pair.Key, StringComparer.Ordinal)) continue;
                dependents[refCol].Add(pair.Key);
                indegree[pair.Key]++;
            }
        }

        // 3) Kahn 拓扑排序：入度 0 的先出队，出队顺序即安全求值顺序
        var queue = new Queue<string>();
        foreach (var name in parsed.Keys)
        {
            if (indegree[name] == 0) queue.Enqueue(name);
        }

        var ordered = new List<string>(parsed.Count);
        while (queue.Count > 0)
        {
            var name = queue.Dequeue();
            ordered.Add(name);
            foreach (var next in dependents[name])
            {
                if (--indegree[next] == 0) queue.Enqueue(next);
            }
        }

        // 4) 没能出队的列：在环里，或依赖环上的列 —— 两种都按「成环」处理
        var resolved = new HashSet<string>(ordered, StringComparer.Ordinal);
        var plans = new List<Plan>(parsed.Count);
        foreach (var name in ordered) plans.Add(parsed[name]);
        foreach (var name in parsed.Keys)
        {
            if (!resolved.Contains(name)) plans.Add(parsed[name].AsCircular());
        }

        return plans;
    }

    private sealed record Plan(string Name, FormulaEngine.Node? Node, string? Error = null)
    {
        public string Run(Func<string, string?> lookup) =>
            Error ?? (Node == null ? FormulaEvaluator.ErrorSyntax : FormulaEvaluator.Evaluate(Node, lookup));

        /// <summary>成环的列：不求值，直接给 #CIRCULAR!，公式本身保留（改掉一条就能恢复）</summary>
        public Plan AsCircular() => new(Name, Node, FormulaEvaluator.ErrorCircular);
    }

    // ================================================================
    // 设置 / 清空公式
    // ================================================================

    /// <summary>
    /// 设置某列的计算公式（<c>formula</c> 传空表示退回普通可编辑列）。
    /// 校验全在这里做完，存进去的一定是「能算且只引用存在的普通列」的公式。
    /// </summary>
    public async Task<ApiResponse> SaveFormulaAsync(int tableId, int userId, SaveFormulaRequest? request)
    {
        if (request == null) return ApiResponse.Fail("请求为空");

        var table = await _repository.FindTableAsync(tableId, userId);
        if (table == null) return ApiResponse.NotFound("表格不存在");

        var column = (request.ColumnName ?? string.Empty).Trim();
        var headers = table.Headers ?? new List<string>();
        if (column.Length == 0 || !headers.Contains(column))
            return ApiResponse.Fail("列不存在，请刷新后重试");

        var meta = ColumnMetaService.Parse(table.ColumnMetaJson);
        var formula = (request.Formula ?? string.Empty).Trim();

        if (formula.Length == 0)
        {
            if (!SetFormula(meta, column, null)) return ApiResponse.Ok("该列本来就不是计算列");
            await PersistAsync(table, meta);
            return ApiResponse.Ok($"列「{column}」已取消计算列，现在可以手动填值");
        }

        if (!FormulaEngine.TryParse(formula, out var node, out var parseError))
            return ApiResponse.Fail("公式有误：" + parseError);

        var referenceError = ValidateReferences(node!, column, headers, meta);
        if (referenceError != null) return ApiResponse.Fail(referenceError);

        // 只在「从普通列变成计算列」时计上限：改写已有计算列的公式不该被上限挡住
        if (!IsComputed(meta, column) && CountComputed(meta) >= MaxComputedColumns)
            return ApiResponse.Fail($"一张表最多 {MaxComputedColumns} 个计算列");

        if (!SetFormula(meta, column, formula))
            return ApiResponse.Ok($"列「{column}」的公式没有变化");

        await PersistAsync(table, meta);
        return ApiResponse.Ok($"列「{column}」已设为计算列：{formula}");
    }

    /// <summary>检查公式引用的列；返回错误说明，合法返回 null</summary>
    private static string? ValidateReferences(
        FormulaEngine.Node node, string column, IReadOnlyList<string> headers, Dictionary<string, ColumnMetaDto> meta)
    {
        var computed = ComputedNames(meta);

        foreach (var used in FormulaEngine.CollectColumns(node!))
        {
            if (string.Equals(used, column, StringComparison.Ordinal))
                return "公式不能引用自己";

            if (!headers.Contains(used))
                return $"公式引用了不存在的列「{used}」";

            // 计算列不能互相引用：一刀切掉之后就不存在环，不必再做图上的环检测
            if (computed.Contains(used, StringComparer.Ordinal))
                return $"「{used}」本身是计算列，计算列之间不能互相引用";
        }

        return null;
    }

    private static int CountComputed(Dictionary<string, ColumnMetaDto> meta) => ComputedNames(meta).Count;

    /// <summary>写入 / 清空公式。返回是否真的有变化（避免无意义的落库）。</summary>
    private static bool SetFormula(Dictionary<string, ColumnMetaDto> meta, string column, string? formula)
    {
        meta.TryGetValue(column, out var item);

        if (formula == null)
        {
            if (item == null || string.IsNullOrEmpty(item.Expr)) return false;
            item.Expr = null;
            // 全默认的条目不留，与 ColumnMetaService「不写无意义条目」的取舍保持一致
            if (item.Width == null && !item.Hidden) meta.Remove(column);
            return true;
        }

        if (item != null && string.Equals(item.Expr, formula, StringComparison.Ordinal)) return false;

        if (item == null)
        {
            item = new ColumnMetaDto();
            meta[column] = item;
        }

        item.Expr = formula;
        return true;
    }

    /// <summary>
    /// 公式改变的是「这一列显示什么」，不是视图偏好，所以照常刷新 UpdatedAt，
    /// 让表格在列表里排到前面 —— 用户会期待「刚改过公式的表」被当成最近改过。
    /// </summary>
    private Task PersistAsync(DynamicTable table, Dictionary<string, ColumnMetaDto> meta) =>
        _repository.SaveColumnMetaAsync(table, ColumnMetaService.Serialize(meta), touchUpdatedAt: true);
}
