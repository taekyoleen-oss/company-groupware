// 회원 삭제 API 검증 — dev 서버(localhost:3000) 실행 상태에서: node scripts/test-delete-user-api.mjs
// 임시 계정을 만들고 (1) 틀린 비밀번호 → 403, 계정 유지 (2) 본인 삭제 → 400 (3) 맞는 비밀번호 → 삭제 를 확인한다.
import { createClient } from '@supabase/supabase-js'
import fs from 'node:fs'
import assert from 'node:assert/strict'

const env = Object.fromEntries(
  fs.readFileSync('.env.local', 'utf8').split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#'))
    .map(l => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1)] })
)
const BASE = process.env.BASE_URL ?? 'http://localhost:3000'
const ADMIN_EMAIL = 'test@example.com'
const ADMIN_PASSWORD = 'password'

// 앱관리자(웹마스터) 로그인 → ssr 쿠키 구성
const supabase = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY)
const { data: signIn, error: signInErr } = await supabase.auth.signInWithPassword({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD })
if (signInErr) { console.error('sign-in failed:', signInErr); process.exit(1) }
const session = signIn.session
const ref = env.NEXT_PUBLIC_SUPABASE_URL.replace('https://', '').split('.')[0]
const cookie = `sb-${ref}-auth-token=${encodeURIComponent(JSON.stringify({
  access_token: session.access_token, refresh_token: session.refresh_token,
  token_type: 'bearer', expires_at: session.expires_at, user: session.user,
}))}`

const admin = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } })
const { data: created, error: createErr } = await admin.auth.admin.createUser({
  email: `delete-test-${Date.now()}@example.com`, password: 'password', email_confirm: true,
  user_metadata: { full_name: '삭제테스트' },
})
if (createErr) { console.error('임시 계정 생성 실패:', createErr); process.exit(1) }
const id = created.user.id

const del = (target, password) => fetch(`${BASE}/api/admin/users/${target}`, {
  method: 'DELETE',
  headers: { 'Content-Type': 'application/json', cookie },
  body: JSON.stringify({ password }),
})
const exists = async () => (await admin.from('cg_profiles').select('id').eq('id', id).maybeSingle()).data !== null

try {
  assert.equal(await exists(), true, '트리거가 프로필을 만들어야 함')

  assert.equal((await del(id, 'wrong-password')).status, 403)
  assert.equal((await del(id, '')).status, 400)
  assert.equal(await exists(), true, '비밀번호가 틀리면 삭제되면 안 됨')
  console.log('✓ 틀린/빈 비밀번호 → 거부, 계정 유지')

  assert.equal((await del(session.user.id, ADMIN_PASSWORD)).status, 400)
  console.log('✓ 본인 계정 삭제 → 거부')

  assert.equal((await del(id, ADMIN_PASSWORD)).status, 200)
  assert.equal(await exists(), false, '프로필이 삭제되어야 함')
  assert.equal((await admin.auth.admin.getUserById(id)).data.user, null, 'auth 계정이 삭제되어야 함')
  console.log('✓ 맞는 비밀번호 → 삭제 완료')
} finally {
  await admin.auth.admin.deleteUser(id).catch(() => {})  // 실패 시에도 임시 계정 정리
}
