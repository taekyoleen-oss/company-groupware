import { NextRequest, NextResponse } from 'next/server'
import { createClient, createAdminClient } from '@/lib/supabase/server'
import { isSuperAdmin } from '@/lib/auth/roles'

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const { data: me } = await supabase.from('cg_profiles').select('role, is_super_admin').eq('id', user.id).single()
  if (!isSuperAdmin(me)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const body = await request.json().catch(() => ({})) as Record<string, unknown>

  // 앱관리자만 변경 가능한 컬럼 화이트리스트 (임의 컬럼 mass-assignment 방지)
  const patch: Record<string, unknown> = {}
  if (typeof body.role === 'string') patch.role = body.role
  if (typeof body.is_super_admin === 'boolean') patch.is_super_admin = body.is_super_admin
  if (typeof body.status === 'string') patch.status = body.status
  if (typeof body.full_name === 'string') patch.full_name = body.full_name
  if (typeof body.color === 'string') patch.color = body.color
  if (body.team_id === null || typeof body.team_id === 'string') patch.team_id = body.team_id
  if (body.approver_id === null || typeof body.approver_id === 'string') patch.approver_id = body.approver_id

  // 앱관리자 자기 자신은 is_super_admin 해제 금지 (서비스 락아웃 방지)
  if (id === user.id && patch.is_super_admin === false) {
    return NextResponse.json({ error: '본인의 앱관리자 권한은 해제할 수 없습니다.' }, { status: 400 })
  }
  if (Object.keys(patch).length === 0) {
    return NextResponse.json({ error: '변경할 항목이 없습니다.' }, { status: 400 })
  }

  // role/is_super_admin/status/approver_id 는 authenticated 컬럼 UPDATE 권한이 회수되어 있어(step28)
  // service_role 로 수행한다. 권한 확인은 위 isSuperAdmin 게이트로 이미 완료.
  const admin = createAdminClient()
  const { data, error } = await admin.from('cg_profiles').update(patch as never).eq('id', id).select().single()
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json(data)
}

// 회원 삭제 — 앱관리자 전용. 실수 방지를 위해 요청자 본인의 비밀번호를 다시 확인한다.
// auth.users 삭제 → cg_profiles 및 본인 소유 데이터(일정/공지/TO-DO/출근/휴가신청 등)는 FK CASCADE 로 함께 삭제된다.
export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user || !user.email) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const { data: me } = await supabase.from('cg_profiles').select('role, is_super_admin').eq('id', user.id).single()
  if (!isSuperAdmin(me)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  if (id === user.id) {
    return NextResponse.json({ error: '본인 계정은 삭제할 수 없습니다.' }, { status: 400 })
  }

  const body = await request.json().catch(() => ({})) as { password?: unknown }
  if (typeof body.password !== 'string' || !body.password) {
    return NextResponse.json({ error: '비밀번호를 입력해주세요.' }, { status: 400 })
  }

  // 비밀번호 재확인. signInWithPassword 는 해당 클라이언트에 사용자 세션을 심으므로
  // 삭제에 쓰는 service_role 클라이언트와 분리한다.
  const { error: signInError } = await createAdminClient().auth.signInWithPassword({
    email: user.email,
    password: body.password,
  })
  if (signInError) {
    return NextResponse.json({ error: '비밀번호가 올바르지 않습니다.' }, { status: 403 })
  }

  const admin = createAdminClient()
  const { data: target } = await admin.from('cg_profiles').select('id, full_name, is_hidden').eq('id', id).single()
  // 개발자 전용 숨김 계정(is_hidden)은 회원 명단에 없으므로 삭제 대상에서도 제외
  if (!target || (target as any).is_hidden) {
    return NextResponse.json({ error: '사용자를 찾을 수 없습니다.' }, { status: 404 })
  }

  const { error } = await admin.auth.admin.deleteUser(id)
  if (error) {
    // 휴가 취소 결재·인사기록 수정·PC 승인 등 다른 기록이 이 회원을 참조(FK, CASCADE 아님)하면 삭제가 거부된다.
    return NextResponse.json(
      { error: '이 회원과 연결된 결재·관리 기록이 있어 삭제할 수 없습니다. 비활성 처리를 이용해 주세요.', detail: error.message },
      { status: 409 },
    )
  }
  return NextResponse.json({ success: true, user: { id: target.id, full_name: target.full_name } })
}
