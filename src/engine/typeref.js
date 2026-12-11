/**
 * 轻量类型引用提取（v0.40）：给调用边做接收者类型消歧。
 * 不依赖 TypeScript 编译器：只认显式可判定的写法（注解/构造/字段），
 * 认不出就不猜（与 Graphify「只在唯一确定时连边」的保守规则一致）。
 */
const VAR_TYPE_ANNOT = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*:\s*([A-Za-z_$][\w$]*(?:<[^<>{};\n]{0,40}>)?)/g
const VAR_NEW = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*new\s+([A-Za-z_$][\w$]*)/g
const FIELD_TYPE = /(?:public|private|protected|readonly|static)\s+(?:readonly\s+)?([A-Za-z_$][\w$]*)\s*:\s*([A-Za-z_$][\w$]*)/g
const VAR_AS = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*[^;\n]{0,120}?\sas\s+([A-Za-z_$][\w$]*)/g
// 参数/属性注解：name: Type（后面必须是 , ) = ; 或换行）；靠「类型必须能解析成唯一声明」过滤噪声
const GENERIC_ANNOT = /(?<![\w$.])([A-Za-z_$][\w$]*)\s*:\s*([A-Za-z_$][\w$]*)(?=\s*[,)=;\n])/g
// 方法调用：obj.method(（排除 this./super./链式/属性访问）
const TYPED_CALL = /(?<![\w$.])([A-Za-z_$][\w$]*)\.([A-Za-z_$][\w$]*)\s*\(/g
// 函数返回类型：function f(...): T / const f = (...): T => / async 变体
const FN_RET = /(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*:\s*([A-Za-z_$][\w$]*(?:<[^<>{};\n]{0,40}>)?)/g
const ARROW_RET = /(?:export\s+)?(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?\([^)]*\)\s*:\s*([A-Za-z_$][\w$]*(?:<[^<>{};\n]{0,40}>)?)\s*=>/g
// 变量由函数调用初始化：const x = fn(...) / await fn(...)
const VAR_CALL = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:await\s+)?([A-Za-z_$][\w$]*)(?:\s*<[^<>{};\n]{0,40}>)?\s*\(/g

function unwrapPromise(t) {
  const s = String(t || '')
  const m = s.match(/^Promise\s*<\s*([A-Za-z_$][\w$]*)\s*>$/)
  return m ? m[1] : baseType(s)
}

function baseType(t) {
  const s = String(t || '').trim()
  const noGeneric = s.replace(/<.*$/, '')
  const parts = noGeneric.split('.')
  const name = parts[parts.length - 1] || ''
  return /^[A-Za-z_$][\w$]*$/.test(name) ? name : ''
}

/** 提取 var → type 映射与 obj.method 调用列表；只保留可静态判定的。 */
export function extractTypedRefs(text, { varCap = 40, callCap = 60 } = {}) {
  const src = String(text || '')
  const vars = Object.create(null)
  const put = (name, type) => {
    if (!name || !type || name in vars) return
    if (Object.keys(vars).length >= varCap) return
    vars[name] = type
  }
  for (const re of [VAR_TYPE_ANNOT, VAR_NEW, FIELD_TYPE, VAR_AS, GENERIC_ANNOT]) {
    re.lastIndex = 0
    let m
    while ((m = re.exec(src))) {
      const type = baseType(m[2])
      if (type) put(m[1], type)
    }
  }
  const ret = Object.create(null)
  for (const re of [FN_RET, ARROW_RET]) {
    re.lastIndex = 0
    let m
    while ((m = re.exec(src))) {
      const type = unwrapPromise(m[2])
      if (type && !(m[1] in ret)) { ret[m[1]] = type; if (Object.keys(ret).length >= varCap) break }
    }
  }
  const vcalls = []
  const seenV = new Set()
  VAR_CALL.lastIndex = 0
  let vm
  while ((vm = VAR_CALL.exec(src))) {
    const v = vm[1]
    const fn = vm[2]
    if (seenV.has(v) || v === 'this') continue
    seenV.add(v)
    vcalls.push([v, fn])
    if (vcalls.length >= callCap) break
  }
  const vset = new Set(vcalls.map((pair) => pair[0]))
  const calls = []
  const seen = new Set()
  TYPED_CALL.lastIndex = 0
  let m
  while ((m = TYPED_CALL.exec(src))) {
    const recv = m[1]
    const method = m[2]
    if (recv === 'this' || recv === 'super' || recv === 'window' || recv === 'process' || recv === 'console' || recv === 'Math' || recv === 'JSON' || recv === 'Object' || recv === 'Promise') continue
    if (!vars[recv] && !vset.has(recv)) continue
    const key = recv + '.' + method
    if (seen.has(key)) continue
    seen.add(key)
    calls.push([recv, method])
    if (calls.length >= callCap) break
  }
  return { vars, calls, ret, vcalls }
}
