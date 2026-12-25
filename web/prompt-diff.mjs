/* word diff: LCS over whitespace-attached tokens, after trimming the shared prefix and suffix */
function tokenize(s) { return s.match(/\s*\S+|\s+$/g) || []; }
function diffTokens(a, b) {
  let pre = 0; while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0; while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const A = a.slice(pre, a.length - suf), B = b.slice(pre, b.length - suf);
  const n = A.length, m = B.length, W = m + 1;
  // Bound the quadratic table to 4 MB / one million cells.
  if ((n + 1) * W > 1_000_000) return null;
  const L = new Int32Array((n + 1) * W);
  const k = t => t.trim();
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--)
    L[i * W + j] = k(A[i]) === k(B[j]) ? L[(i + 1) * W + j + 1] + 1 : Math.max(L[(i + 1) * W + j], L[i * W + j + 1]);
  const ops = [];
  const push = (t, s) => { const last = ops[ops.length - 1]; if (last && last.t === t) last.s += s; else ops.push({t, s}); };
  if (pre) push("=", a.slice(0, pre).join(""));
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (k(A[i]) === k(B[j])) { push("=", B[j]); i++; j++; }
    else if (L[(i + 1) * W + j] >= L[i * W + j + 1]) { push("-", A[i]); i++; }
    else { push("+", B[j]); j++; }
  }
  while (i < n) push("-", A[i++]);
  while (j < m) push("+", B[j++]);
  if (suf) push("=", a.slice(a.length - suf).join(""));
  return ops;
}

export {tokenize, diffTokens};
