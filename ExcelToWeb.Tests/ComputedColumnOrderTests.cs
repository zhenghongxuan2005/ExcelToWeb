using ExcelToWeb.DTOs;
using ExcelToWeb.Services.Excel;
using Xunit;

namespace ExcelToWeb.Tests;

/// <summary>
/// 计算列的求值顺序与环检测。
///
/// 这里守的是一条曾被静默违反的约定：计算列可以引用另一个计算列。
/// 旧实现按 ColumnMetaJson 的键序求值，被引用的列排在后面时读到空串，
/// 结果是**一个看起来完全正常的错值**。下面每个用例都刻意把「被引用者」写在后面。
/// </summary>
public class ComputedColumnOrderTests
{
    private static ColumnMetaDto Fx(string expr) => new() { Expr = expr };

    private static List<Dictionary<string, object>> Rows(params (string Column, string Value)[] cells)
    {
        var row = new Dictionary<string, object>();
        foreach (var (column, value) in cells) row[column] = value;
        return new List<Dictionary<string, object>> { row };
    }

    private static Dictionary<string, object> Apply(
        string[] headers, Dictionary<string, ColumnMetaDto> meta, List<Dictionary<string, object>> rows)
    {
        ComputedColumnService.Apply(headers, meta, rows);
        return rows[0];
    }

    [Fact]
    public void 被引用的计算列写在后面_仍然先算()
    {
        var meta = new Dictionary<string, ColumnMetaDto>
        {
            ["A"] = Fx("B * 2"),      // A 先定义，却依赖后定义的 B
            ["B"] = Fx("X + 1")
        };

        var row = Apply(new[] { "X", "A", "B" }, meta, Rows(("X", "3")));

        Assert.Equal("4", row["B"]);
        Assert.Equal("8", row["A"]);
    }

    [Fact]
    public void 三级依赖链按拓扑序求值()
    {
        var meta = new Dictionary<string, ColumnMetaDto>
        {
            ["C"] = Fx("A + 1"),
            ["B"] = Fx("A * 2"),
            ["A"] = Fx("X + 1")
        };

        var row = Apply(new[] { "X", "A", "B", "C" }, meta, Rows(("X", "3")));

        Assert.Equal("4", row["A"]);
        Assert.Equal("8", row["B"]);
        Assert.Equal("5", row["C"]);
    }

    [Fact]
    public void 同一条公式里重复引用同一列_只算一条边()
    {
        // 入度被重复计数时 B 会永远出不了队，被误判成环
        var meta = new Dictionary<string, ColumnMetaDto>
        {
            ["A"] = Fx("B + B"),
            ["B"] = Fx("X + 1")
        };

        var row = Apply(new[] { "X", "A", "B" }, meta, Rows(("X", "3")));

        Assert.Equal("8", row["A"]);
    }

    [Fact]
    public void 自引用判为环()
    {
        var meta = new Dictionary<string, ColumnMetaDto> { ["A"] = Fx("A + 1") };

        var row = Apply(new[] { "X", "A" }, meta, Rows(("X", "1")));

        Assert.Equal(FormulaEvaluator.ErrorCircular, row["A"]);
    }

    [Fact]
    public void 两列互引_两列都标环()
    {
        var meta = new Dictionary<string, ColumnMetaDto>
        {
            ["A"] = Fx("B + 1"),
            ["B"] = Fx("A + 1")
        };

        var row = Apply(new[] { "X", "A", "B" }, meta, Rows(("X", "1")));

        Assert.Equal(FormulaEvaluator.ErrorCircular, row["A"]);
        Assert.Equal(FormulaEvaluator.ErrorCircular, row["B"]);
    }

    [Fact]
    public void 环外的计算列照常求值()
    {
        var meta = new Dictionary<string, ColumnMetaDto>
        {
            ["A"] = Fx("B + 1"),
            ["B"] = Fx("A + 1"),
            ["C"] = Fx("X * 10")
        };

        var row = Apply(new[] { "X", "A", "B", "C" }, meta, Rows(("X", "3")));

        Assert.Equal("30", row["C"]);
        Assert.Equal(FormulaEvaluator.ErrorCircular, row["A"]);
    }

    [Fact]
    public void 普通列不参与依赖图()
    {
        // B 是普通数据列（没有公式），引用它不该产生依赖边，也不该被当成环
        var meta = new Dictionary<string, ColumnMetaDto> { ["A"] = Fx("B + 1") };

        var row = Apply(new[] { "B", "A" }, meta, Rows(("B", "41")));

        Assert.Equal("42", row["A"]);
    }

    [Fact]
    public void 语法错的公式仍给语法错误()
    {
        var meta = new Dictionary<string, ColumnMetaDto> { ["A"] = Fx("1 +") };

        var row = Apply(new[] { "X", "A" }, meta, Rows(("X", "1")));

        Assert.Equal(FormulaEvaluator.ErrorSyntax, row["A"]);
    }
}
