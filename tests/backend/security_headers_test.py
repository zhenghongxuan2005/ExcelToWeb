# -*- coding: utf-8 -*-
"""HTTP 安全响应头（Middleware/SecurityHeadersMiddleware.cs）的回归。

为什么单独一个文件：这些头不在任何 Controller 的返回值里，只能从响应对象上验；
而且要分三条路径验 —— 首页（静态文件）、静态资源、未登录的 401。因为中间件一旦
注册到 UseStaticFiles 之后，API 有头、页面本身反而裸奔，浏览器里照样不生效。

口径说明：script-src 带 'unsafe-inline' 是**刻意的**（全站 49 处内联事件，
去掉要重写事件绑定）。所以这里只锁「头在不在、关键指令在不在」，
不锁「策略是否严格」—— 严格化是另一件事，别让这条用例变成假的安全感。
"""
import sys
import urllib.error
import urllib.request

sys.path.insert(0, "tests/backend/helpers")
from smoke_base import BASE

# smoke_base 的 BASE 指向 .../api，这里要的是站点根
ROOT = BASE[:-4] if BASE.endswith("/api") else BASE

fails = 0
passed = 0


def check(name, cond, extra=""):
    global fails, passed
    if cond:
        passed += 1
        print("  PASS", name)
    else:
        fails += 1
        print("  FAIL", name, "->", extra)


def fetch(path):
    """取一次响应，返回 (状态码, headers)。header 名大小写不敏感（HTTPMessage 自带）。"""
    req = urllib.request.Request(ROOT + path, method="GET")
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return r.status, r.headers
    except urllib.error.HTTPError as e:
        return e.code, e.headers


def csp_of(headers):
    return headers.get("Content-Security-Policy") or ""


# ============================================================
print("[1] 首页：静态文件路径也必须带头")
# ============================================================
status, headers = fetch("/index.html")
check("首页可访问", status == 200, status)
policy = csp_of(headers)
check("首页下发 CSP", bool(policy), dict(headers))

# ============================================================
print("\n[2] 静态资源：证明中间件在 UseStaticFiles 之前")
# ============================================================
status, headers = fetch("/js/app.js")
check("JS 资源可访问", status == 200, status)
check("JS 资源下发 CSP", bool(csp_of(headers)))
status, headers = fetch("/css/table.css")
check("CSS 资源下发 CSP", bool(csp_of(headers)))

# ============================================================
print("\n[3] 401 路径：认证中间件短路时头不能丢")
# ============================================================
status, headers = fetch("/api/excel/query?tableId=1")
check("未登录访问受保护接口返回 401", status == 401, status)
check("401 响应仍带 CSP", bool(csp_of(headers)))

# ============================================================
print("\n[4] 策略内容：关键指令与外链白名单")
# ============================================================
status, headers = fetch("/index.html")
policy = csp_of(headers)
check("default-src 限定同源", "default-src 'self'" in policy, policy)
check("object-src 全禁（挡插件型注入）", "object-src 'none'" in policy, policy)
check("base-uri 限定同源（挡 base 劫持）", "base-uri 'self'" in policy, policy)
check("frame-ancestors 全禁（挡点击劫持）", "frame-ancestors 'none'" in policy, policy)
check("form-action 限定同源", "form-action 'self'" in policy, policy)
# 看板依赖 ECharts CDN，漏了这两个源整块图表会白屏
check("放行 jsdelivr（ECharts 主源）", "cdn.jsdelivr.net" in policy, policy)
check("放行 npmmirror（ECharts 回退源）", "registry.npmmirror.com" in policy, policy)

# ============================================================
print("\n[5] 其余安全头")
# ============================================================
check("X-Content-Type-Options: nosniff", headers.get("X-Content-Type-Options") == "nosniff",
      headers.get("X-Content-Type-Options"))
check("X-Frame-Options: DENY", headers.get("X-Frame-Options") == "DENY",
      headers.get("X-Frame-Options"))
check("Referrer-Policy 已设置", bool(headers.get("Referrer-Policy")),
      headers.get("Referrer-Policy"))
# 健康检查给探针用，同样不该漏头（顺带覆盖「非 MVC 端点」这条路径）
status, headers = fetch("/health")
check("健康检查端点带 CSP", status == 200 and bool(csp_of(headers)), status)

print("\n================ 结果：%d 通过 / %d 失败 ================" % (passed, fails))
sys.exit(0 if fails == 0 else 1)
