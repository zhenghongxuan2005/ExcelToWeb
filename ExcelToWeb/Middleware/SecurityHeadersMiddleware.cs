namespace ExcelToWeb.Middleware;

/// <summary>
/// 安全响应头：CSP、nosniff、Referrer-Policy、X-Frame-Options。
///
/// 必须注册在 UseStaticFiles 之前：静态资源由它直接短路返回，晚于它的中间件
/// 碰不到 index.html / *.js 的响应，等于只给 ApiController 加了头。
///
/// 关于 <c>'unsafe-inline'</c> 这个取舍（别当成疏漏）：
///   全站 49 处内联事件（index.html 里 26 处 onclick）+ 49 处脚本拼出来的 style 属性，
///   前端又是零构建、直接由静态文件托管。去掉 'unsafe-inline' 只有两条路：
///   把内联事件全改成事件委托、把行内样式抽成 class（一天以上的重构，且要重跑全部前端用例），
///   或者给每个页面发 nonce（零构建下没有模板引擎，只能靠中间件改写 HTML 字符串）。
///   两条都不值当。所以这里的收益要说准：
///     · 拿到的是 object-src / base-uri / frame-ancestors / form-action 这几项硬防护
///     · 挡住的是「意外冒出来的外链脚本」与 CDN 之外的脚本源
///     · 拿不到的是「防住 XSS」—— 那仍然靠所有动态内容先过 escapeHtml
///   文档与面试口径都按这个说，别写成「已加固 XSS」。
/// </summary>
public class SecurityHeadersMiddleware
{
    /// <summary>
    /// 允许的脚本源：jsdelivr（ECharts 主源）与 npmmirror（dashboard.html 的 document.write 回退源）。
    /// 新增外链 CDN 时必须同步这里，否则浏览器控制台会报 CSP 拦截。
    /// </summary>
    private const string Policy =
        "default-src 'self'; " +
        "script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net https://registry.npmmirror.com; " +
        "style-src 'self' 'unsafe-inline'; " +
        "img-src 'self' data: blob:; " +
        "font-src 'self' data:; " +
        "connect-src 'self'; " +
        "object-src 'none'; " +
        "base-uri 'self'; " +
        "frame-ancestors 'none'; " +
        "form-action 'self'";

    private readonly RequestDelegate _next;

    public SecurityHeadersMiddleware(RequestDelegate next) => _next = next;

    public async Task InvokeAsync(HttpContext context)
    {
        var headers = context.Response.Headers;
        headers["Content-Security-Policy"] = Policy;

        // 禁止浏览器猜 MIME：上传的 xlsx 被当 HTML 解释是一条经典的存储型 XSS 路径
        headers["X-Content-Type-Options"] = "nosniff";

        // 跨站时不带完整路径，避免表格 id / 接口路径出现在第三方 Referer 里
        headers["Referrer-Policy"] = "strict-origin-when-cross-origin";

        // frame-ancestors 的旧浏览器兜底（现代浏览器读 CSP 那一行）
        headers["X-Frame-Options"] = "DENY";

        await _next(context);
    }
}
