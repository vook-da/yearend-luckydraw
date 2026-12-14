-- =====================================================================
--  출판콘텐츠사업단 연말 럭키드로우 · Supabase 설정
--  Supabase 대시보드 → SQL Editor → New query 에 전부 붙여넣고 Run 하세요.
--  여러 번 실행해도 괜찮습니다. (데이터는 유지되고 함수만 새로 덮어씁니다)
--
--  ★ 진행자 비밀번호: 아래 '1225' 를 원하는 값으로 바꾼 뒤 실행하세요.
-- =====================================================================

create extension if not exists pgcrypto;

-- ---------- 테이블 ----------
create table if not exists ld_state(
  id int primary key default 1 check (id = 1),
  phase text not null default 'lobby',          -- lobby | draw | battle | end
  open boolean not null default true,            -- 입장·번호 선택 가능 여부
  total int not null default 29,                 -- 번호판 칸 수
  cur jsonb,                                     -- 진행 중인 추첨
  battle jsonb not null default '{"status":"idle"}'::jsonb,
  updated_at timestamptz not null default now()
);
insert into ld_state(id) values (1) on conflict (id) do nothing;

create table if not exists ld_players(
  id uuid primary key default gen_random_uuid(),
  name text not null,
  num int unique,
  team int,
  absent boolean not null default false,
  taps int not null default 0,
  created_at timestamptz not null default now()
);

create table if not exists ld_prizes(
  id serial primary key,
  sort int not null default 0,
  name text not null,
  cnt int not null default 1,
  img text
);

create table if not exists ld_winners(
  id bigserial primary key,
  prize_id int not null references ld_prizes(id) on delete cascade,
  player_id uuid not null references ld_players(id) on delete cascade,
  created_at timestamptz not null default now()
);

create table if not exists ld_secret(id int primary key default 1 check (id = 1), pw text not null);
insert into ld_secret(id, pw) values (1, '1225')
  on conflict (id) do update set pw = excluded.pw;

-- 기본 상품 (처음 한 번만 들어갑니다)
insert into ld_prizes(sort, name, cnt, img)
select * from (values
  (1, '코코호두 반반', 3, 'img/prize1.jpg'),
  (2, '계란 담요', 2, 'img/prize2.jpg'),
  (3, '식사권 (3만 원 상당)', 1, 'img/prize3.jpg'),
  (4, '치이카와 스트레스볼 3종', 1, 'img/prize4.jpg'),
  (5, '반차', 2, 'img/prize5.jpg'),
  (6, '연차', 1, 'img/prize6.jpg')
) v(sort, name, cnt, img)
where not exists (select 1 from ld_prizes);

-- ---------- 보안: 읽기만 공개, 쓰기는 아래 함수로만 ----------
alter table ld_state   enable row level security;
alter table ld_players enable row level security;
alter table ld_prizes  enable row level security;
alter table ld_winners enable row level security;
alter table ld_secret  enable row level security;   -- 정책 없음 = 아무도 못 읽음

drop policy if exists ld_read on ld_state;   create policy ld_read on ld_state   for select using (true);
drop policy if exists ld_read on ld_players; create policy ld_read on ld_players for select using (true);
drop policy if exists ld_read on ld_prizes;  create policy ld_read on ld_prizes  for select using (true);
drop policy if exists ld_read on ld_winners; create policy ld_read on ld_winners for select using (true);

-- ---------- 실시간 반영 ----------
-- 참가자 표(ld_players)는 연타 때 변경이 너무 잦아서 실시간 방송에서 빼고, 화면이 주기적으로 읽어 갑니다.
do $$
declare t text;
begin
  if exists (select 1 from pg_publication_tables
             where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'ld_players') then
    alter publication supabase_realtime drop table public.ld_players;
  end if;
  foreach t in array array['ld_state','ld_prizes','ld_winners'] loop
    if not exists (select 1 from pg_publication_tables
                   where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

-- =====================================================================
--  함수
-- =====================================================================

-- 서버 시각(ms) : 모든 화면이 같은 시계로 움직이게
create or replace function ld_now() returns double precision
language sql volatile as $$ select extract(epoch from clock_timestamp()) * 1000 $$;

create or replace function ld_auth(p_pw text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from ld_secret where pw = p_pw) then
    raise exception 'BAD_PW';
  end if;
end $$;

create or replace function ld_host_check(p_pw text) returns boolean
language sql security definer set search_path = public as $$
  select exists (select 1 from ld_secret where pw = p_pw)
$$;

-- ---------- 참가자 ----------
create or replace function ld_join(p_name text) returns uuid
language plpgsql security definer set search_path = public as $$
declare v uuid; s ld_state;
begin
  select * into s from ld_state where id = 1;
  if not s.open then raise exception 'CLOSED'; end if;
  p_name := left(btrim(coalesce(p_name, '')), 10);
  if p_name = '' then raise exception 'EMPTY'; end if;
  insert into ld_players(name) values (p_name) returning id into v;
  return v;
end $$;

create or replace function ld_pick(p_id uuid, p_num int) returns boolean
language plpgsql security definer set search_path = public as $$
declare s ld_state;
begin
  select * into s from ld_state where id = 1;
  if not s.open or p_num < 1 or p_num > s.total then return false; end if;
  update ld_players set num = p_num where id = p_id and num is null;
  return found;
exception when unique_violation then
  return false;
end $$;

create or replace function ld_tap(p_id uuid, p_n int) returns void
language plpgsql security definer set search_path = public as $$
declare b jsonb; t double precision;
begin
  select battle into b from ld_state where id = 1;
  if b->>'status' is distinct from 'live' then return; end if;
  t := ld_now();
  if t < (b->>'go_at')::float8 or t > (b->>'end_at')::float8 + 1500 then return; end if;
  update ld_players set taps = taps + least(greatest(coalesce(p_n, 0), 0), 25)
   where id = p_id and team is not null;
end $$;

-- 연타전 집계 (시간이 끝난 뒤 아무 화면에서나 호출, 한 번만 반영됨)
create or replace function ld_battle_finish() returns void
language plpgsql security definer set search_path = public as $$
declare b jsonb; sc jsonb;
begin
  select battle into b from ld_state where id = 1 for update;
  if b->>'status' is distinct from 'live' then return; end if;
  if ld_now() < (b->>'end_at')::float8 + 1200 then return; end if;
  select coalesce(jsonb_agg(jsonb_build_object('team', team, 'sum', s, 'n', n, 'avg', a)
                            order by a desc, s desc, team), '[]'::jsonb)
    into sc
    from (select team, sum(taps)::int s, count(*)::int n, sum(taps)::float8 / count(*) a
            from ld_players where team is not null and not absent group by team) q;
  update ld_state
     set battle = b || jsonb_build_object('status', 'done', 'winner', (sc->0->>'team')::int, 'scores', sc),
         updated_at = now()
   where id = 1;
end $$;

-- ---------- 진행자 ----------
create or replace function ld_host_state(p_pw text, p_patch jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare mx int;
begin
  perform ld_auth(p_pw);
  select coalesce(max(num), 1) into mx from ld_players;
  update ld_state set
    phase = coalesce(p_patch->>'phase', phase),
    open  = coalesce((p_patch->>'open')::boolean, open),
    total = greatest(mx, least(60, coalesce((p_patch->>'total')::int, total))),
    updated_at = now()
  where id = 1;
end $$;

create or replace function ld_host_draw(p_pw text, p_prize int) returns void
language plpgsql security definer set search_path = public as $$
declare s ld_state; pr ld_prizes; w ld_players; r int;
begin
  perform ld_auth(p_pw);
  select * into s from ld_state where id = 1 for update;
  if s.cur is not null and ld_now() < (s.cur->>'start')::float8 + (s.cur->>'dur')::float8 then
    raise exception 'SPINNING';
  end if;
  select * into pr from ld_prizes where id = p_prize;
  if pr.id is null then raise exception 'NO_PRIZE'; end if;
  select count(*) into r from ld_winners where prize_id = p_prize;
  if r >= pr.cnt then raise exception 'FULL'; end if;
  select * into w from ld_players p
   where p.num is not null and not p.absent
     and not exists (select 1 from ld_winners x where x.player_id = p.id)
   order by random() limit 1;
  if w.id is null then raise exception 'NO_POOL'; end if;
  insert into ld_winners(prize_id, player_id) values (p_prize, w.id);
  update ld_state set
    phase = 'draw', open = false,
    cur = jsonb_build_object('id', gen_random_uuid(), 'prize_id', p_prize, 'player_id', w.id,
                             'num', w.num, 'round', r + 1, 'start', ld_now() + 500, 'dur', 5600),
    updated_at = now()
  where id = 1;
end $$;

-- 당첨자가 자리에 없을 때: 불참 처리하고 같은 상품 다시 추첨
create or replace function ld_host_redraw(p_pw text) returns void
language plpgsql security definer set search_path = public as $$
declare s ld_state;
begin
  perform ld_auth(p_pw);
  select * into s from ld_state where id = 1;
  if s.cur is null then return; end if;
  if ld_now() < (s.cur->>'start')::float8 + (s.cur->>'dur')::float8 then raise exception 'SPINNING'; end if;
  update ld_players set absent = true where id = (s.cur->>'player_id')::uuid;
  delete from ld_winners where player_id = (s.cur->>'player_id')::uuid and prize_id = (s.cur->>'prize_id')::int;
  update ld_state set cur = null where id = 1;
  perform ld_host_draw(p_pw, (s.cur->>'prize_id')::int);
end $$;

create or replace function ld_host_player(p_pw text, p_id uuid, p_action text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform ld_auth(p_pw);
  if p_action = 'delete' then
    delete from ld_players where id = p_id;
  elsif p_action = 'absent' then
    update ld_players set absent = true where id = p_id;
  elsif p_action = 'present' then
    update ld_players set absent = false where id = p_id;
  end if;
end $$;

-- 4명씩 랜덤 팀, 남는 인원은 몇 팀에 1명씩 더
create or replace function ld_host_teams(p_pw text) returns void
language plpgsql security definer set search_path = public as $$
declare n int; k int;
begin
  perform ld_auth(p_pw);
  select count(*) into n from ld_players where not absent;
  k := greatest(1, n / 4);
  update ld_players set team = null where team is not null;
  update ld_players p set team = q.t
    from (select id, ((row_number() over (order by random())) - 1) % k as t
            from ld_players where not absent) q
   where p.id = q.id;
  update ld_state set battle = '{"status":"idle"}'::jsonb,
                      phase = case when phase = 'battle' then 'lobby' else phase end,
                      updated_at = now()
   where id = 1;
end $$;

create or replace function ld_host_battle(p_pw text, p_action text) returns void
language plpgsql security definer set search_path = public as $$
declare b jsonb; t double precision;
begin
  perform ld_auth(p_pw);
  select battle into b from ld_state where id = 1 for update;
  if p_action = 'ready' then
    if b->>'status' = 'live' then raise exception 'LIVE'; end if;
    if not exists (select 1 from ld_players where team is not null) then raise exception 'NO_TEAM'; end if;
    update ld_players set taps = 0 where taps <> 0;
    update ld_state set phase = 'battle', open = false, battle = '{"status":"ready"}'::jsonb, updated_at = now() where id = 1;
  elsif p_action = 'go' then
    if b->>'status' is distinct from 'ready' then raise exception 'NOT_READY'; end if;
    t := ld_now() + 3500;
    update ld_state set battle = jsonb_build_object('status', 'live', 'go_at', t, 'end_at', t + 20000),
                        updated_at = now()
     where id = 1;
  end if;
end $$;

-- 상품 목록 저장: [{id?, name, cnt, img}] 순서대로
create or replace function ld_host_prizes(p_pw text, p_list jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare e jsonb; i int := 0; keep int[] := '{}'; nid int;
begin
  perform ld_auth(p_pw);
  for e in select * from jsonb_array_elements(p_list) loop
    i := i + 1;
    if (e->>'id') is not null and exists (select 1 from ld_prizes where id = (e->>'id')::int) then
      update ld_prizes set sort = i, name = coalesce(nullif(btrim(e->>'name'), ''), name),
             cnt = greatest(1, coalesce((e->>'cnt')::int, cnt)), img = nullif(btrim(coalesce(e->>'img', '')), '')
       where id = (e->>'id')::int;
      keep := keep || (e->>'id')::int;
    else
      insert into ld_prizes(sort, name, cnt, img)
      values (i, coalesce(nullif(btrim(e->>'name'), ''), '새 상품'), greatest(1, coalesce((e->>'cnt')::int, 1)),
              nullif(btrim(coalesce(e->>'img', '')), ''))
      returning id into nid;
      keep := keep || nid;
    end if;
  end loop;
  delete from ld_prizes where not (id = any(keep));
end $$;

-- 처음부터: 참가자·당첨 기록 모두 삭제 (상품 목록은 유지)
create or replace function ld_host_reset(p_pw text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform ld_auth(p_pw);
  delete from ld_winners where id is not null;
  delete from ld_players where id is not null;
  update ld_state set phase = 'lobby', open = true, cur = null,
                      battle = '{"status":"idle"}'::jsonb, updated_at = now()
   where id = 1;
end $$;

-- 내부용 함수는 바깥에서 못 부르게
revoke execute on function ld_auth(text) from public, anon, authenticated;
