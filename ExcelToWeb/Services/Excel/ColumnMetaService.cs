using System.Text.Json;
using ExcelToWeb.Caching;
using ExcelToWeb.DTOs;
using ExcelToWeb.Models;

namespace ExcelToWeb.Services.Excel;

/// <summary>
/// 列视图元数据（列宽 / 是否隐藏）的读写。
/// 存在 DynamicTables.ColumnMetaJson 里，按列名索引 —— 列增删改时只需同步键名，
/// 与 ColumnStructureService 的 renames / dropped 一一对应。
/// 项目没有 EF Migrations，补列语句见 Program.cs（幂等）。
/// </summary>
public class ColumnMetaService
{
    /// <summary>列宽允许范围（px），与前端 setColumnWidth 的 60~600 同一量纲，留一点余量</summary>
    private const int MinWidth = 40;
    private const int MaxWidth = 600;

    /// <summary>最多保存多少列的元数据，与列数上限（200）一致</summary>
    private const int MaxEntries = 200;

    private readonly TableRepository _repository;
    private readonly AppCache _cache;

    public ColumnMetaService(TableRepository repository, AppCache cache)
    {
        _repository = repository;
        _cache = cache;
    }

    /// <summary>
    /// 读取某表的列元数据；表不存在或从未调整过列时返回空字典。
    ///
    /// 这里缓存的是**反序列化之后的字典**，不是列元数据原文：
    /// 原文本来就跟着 DynamicTable 一起从库里取回来了，缓存它等于多一次网络往返；
    /// 真正被反复执行的是 <see cref="Parse"/> 加下游遍历（表格加载、看板、导出都会走一遍）。
    ///
    /// 归属校验（<c>FindTableAsync</c>）必须在读缓存**之前**做完：
    /// 缓存键只有 tableId，跳过校验就等于「知道表 id 就能读别人的列设置」。
    /// </summary>
    public async Task<Dictionary<string, ColumnMetaDto>> GetAsync(int tableId, int userId)
    {
        var table = await _repository.FindTableAsync(tableId, userId);
        if (table == null) return new Dictionary<string, ColumnMetaDto>();

        return await _cache.GetOrCreateAsync(
            CacheKeys.ColumnMeta(tableId),
            _ => Task.FromResult(Parse(table.ColumnMetaJson)),
            CacheTtl.ColumnMeta);
    }

    /// <summary>
    /// 保存列视图偏好，语义是「整表覆盖」：
    ///   - 只接受当前表头里存在的列名（列已删、前端还拿着旧列表时不会写入垃圾键）
    ///   - 列宽夹到 [MinWidth, MaxWidth]
    ///   - 全默认（无宽度、不隐藏、无公式）的列不写，避免 JSON 随列数无意义膨胀
    ///   - 所有列都是默认值时存 null
    /// 注意不更新 UpdatedAt：调列宽属于视图偏好，不该让表格在列表里跳到最前。
    ///
    /// 公式（Expr）**只认库里的那份**，请求里的 Expr 一律忽略：
    /// 本接口只负责列宽与隐藏，公式有专门的接口（ComputedColumnService.SaveFormulaAsync）
    /// 会做语法与引用校验。前端送来的元数据里不含公式，若在这里整表覆盖，一次调列宽
    /// 就能把用户的公式抹掉。
    /// </summary>
    public async Task<ApiResponse> SaveAsync(int tableId, int userId, SaveColumnMetaRequest? request)
    {
        if (request == null) return ApiResponse.Fail("请求为空");

        var table = await _repository.FindTableAsync(tableId, userId);
        if (table == null) return ApiResponse.NotFound("表格不存在");

        var headers = new HashSet<string>(table.Headers ?? new List<string>(), StringComparer.Ordinal);
        var stored = Parse(table.ColumnMetaJson);
        var clean = new Dictionary<string, ColumnMetaDto>(StringComparer.Ordinal);

        foreach (var pair in request.Meta ?? new Dictionary<string, ColumnMetaDto>())
        {
            if (clean.Count >= MaxEntries) break;

            var name = pair.Key;
            var meta = pair.Value;
            if (string.IsNullOrEmpty(name) || !headers.Contains(name)) continue;

            int? width = meta?.Width;
            if (width.HasValue) width = Math.Clamp(width.Value, MinWidth, MaxWidth);
            var hidden = meta?.Hidden ?? false;

            stored.TryGetValue(name, out var existing);
            var expr = existing?.Expr;

            var item = new ColumnMetaDto
            {
                Width = width,
                Hidden = hidden,
                Expr = expr,
                // 非法值一律归一成默认（不整单拒绝）：一个坏字段不该让整次保存失败
                Align = NormalizeAlign(meta?.Align),
                FontSize = NormalizeFontSize(meta?.FontSize),
                NumberFormat = NormalizeNumberFormat(meta?.NumberFormat),
                Wrap = meta?.Wrap ?? false
            };

            if (IsDefault(item)) continue;
            clean[name] = item;
        }

        // 计算列即使没调过任何偏好也不会出现在请求里，必须把库里那份补回来 ——
        // 否则「点开列设置再保存一次」这种动作就会顺手删掉用户的公式与格式。
        // 这里整条拷贝而不是只拷 Expr：格式同样属于「请求里没有、不能丢」的部分。
        foreach (var pair in stored)
        {
            if (clean.Count >= MaxEntries) break;
            if (clean.ContainsKey(pair.Key)) continue;
            if (string.IsNullOrEmpty(pair.Value?.Expr)) continue;
            if (!headers.Contains(pair.Key)) continue;

            clean[pair.Key] = pair.Value;
        }

        await _repository.SaveColumnMetaAsync(table, Serialize(clean));
        return ApiResponse.Ok("列设置已保存");
    }

    /// <summary>列级格式的合法取值。前端只提供这几档，这里再挡一次 —— 元数据是用户可写的。</summary>
    private static readonly string[] Aligns = { "left", "center", "right" };
    private static readonly string[] NumberFormats = { "general", "thousand", "decimal2", "percent" };

    private static string? NormalizeAlign(string? align) =>
        align != null && Array.IndexOf(Aligns, align) >= 0 ? align : null;

    /// <summary>字号夹到 10~24px：太小看不见，太大会把行撑坏</summary>
    private static int? NormalizeFontSize(int? size) =>
        size.HasValue ? Math.Clamp(size.Value, 10, 24) : null;

    /// <summary>general 等价于「不设置」，归一成 null，避免 JSON 里出现无意义的键</summary>
    private static string? NormalizeNumberFormat(string? format) =>
        format != null && format != "general" && Array.IndexOf(NumberFormats, format) >= 0 ? format : null;

    /// <summary>全默认的列不写进 JSON，避免元数据随列数无意义膨胀</summary>
    private static bool IsDefault(ColumnMetaDto item) =>
        !item.Width.HasValue && !item.Hidden && !item.Wrap
        && item.Align == null && item.FontSize == null && item.NumberFormat == null
        && string.IsNullOrEmpty(item.Expr);

    /// <summary>序列化列元数据；没有任何要保存的内容时返回 null（存 null 而不是 "{}"）</summary>
    public static string? Serialize(Dictionary<string, ColumnMetaDto> meta) =>
        meta.Count == 0 ? null : JsonSerializer.Serialize(meta);

    /// <summary>反序列化列元数据；内容损坏时退化成空字典，不让一段脏 JSON 挡住整表加载</summary>
    public static Dictionary<string, ColumnMetaDto> Parse(string? json)
    {
        if (string.IsNullOrWhiteSpace(json)) return new Dictionary<string, ColumnMetaDto>();

        try
        {
            return JsonSerializer.Deserialize<Dictionary<string, ColumnMetaDto>>(json)
                   ?? new Dictionary<string, ColumnMetaDto>();
        }
        catch (JsonException)
        {
            return new Dictionary<string, ColumnMetaDto>();
        }
    }

    /// <summary>
    /// 列结构变更后同步修剪元数据：rename 迁键、dropped 删键。
    /// 顺序不能反 —— rename 的源列同时也在 dropped 里（旧名不在新列表），
    /// 必须先把元数据搬到新名下再按 dropped 删，否则一改名就丢掉该列的列宽。
    /// （与 RuleService.MigrateForColumnsAsync 是同一类交叉问题，改这里时请一起看。）
    ///
    /// 之后还要修公式里引用的列名：公式写的是列名，列改名 / 被删了公式得跟着走。
    /// 公式引用了被删列时整条公式作废（置 null，该列退回普通可编辑列）——
    /// 留着一个引用不存在列的公式，只会得到一列永远算不出来的 #REF!，
    /// 而且它还是只读的，用户除了再删一次列没有别的出路。
    /// </summary>
    public static Dictionary<string, ColumnMetaDto> PruneForColumns(
        Dictionary<string, ColumnMetaDto> meta,
        IEnumerable<ColumnRenameItem> renames,
        IEnumerable<string> dropped)
    {
        var result = new Dictionary<string, ColumnMetaDto>(meta, StringComparer.Ordinal);

        var renameList = renames.ToList();
        var droppedList = dropped.ToList();

        foreach (var r in renameList)
        {
            if (result.TryGetValue(r.OldName, out var moved))
            {
                result.Remove(r.OldName);
                result[r.NewName] = moved;
            }
        }

        foreach (var d in droppedList) result.Remove(d);

        var renameMap = renameList
            .GroupBy(r => r.OldName, StringComparer.Ordinal)
            .ToDictionary(g => g.Key, g => g.First().NewName, StringComparer.Ordinal);

        foreach (var name in result.Keys.ToList())
        {
            var item = result[name];
            if (string.IsNullOrEmpty(item?.Expr)) continue;

            item.Expr = FormulaEngine.TryRenameColumns(item.Expr!, renameMap, droppedList, out var updated)
                ? updated
                : null;
        }

        // 公式被清掉后可能变成「全默认」条目，顺手删掉，别在 JSON 里留垃圾键
        foreach (var name in result.Keys.ToList())
        {
            if (result[name] == null || IsDefault(result[name])) result.Remove(name);
        }

        return result;
    }
}
