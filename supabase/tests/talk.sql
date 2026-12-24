-- What people say on a call, against the deployed API with the real AI: their plan read out,
-- an item moved, "call me at ten", a note, a whole goal, "I took it". Typed here instead of spoken.
-- And what they type to the assistant one after another: chat() below.
--
-- Run one part at a time (each a call of its own, under a minute; the free AI plan allows
-- about two turns a minute):   select * from pg_temp.talk(1);   parts 1 to 6
--                              select * from pg_temp.chat(1);   parts 1 and 2
--                              select * from pg_temp.usual();   the everyday answers, which need no AI
--
-- Each part makes a throwaway account (for a call with a class every day at 14:00 and a goal every
-- day at 20:00), talks, checks the plan afterwards and deletes the account.

create or replace function pg_temp.j(p text) returns jsonb language plpgsql immutable as $$
begin return p::jsonb; exception when others then return null; end $$;

create or replace function pg_temp.call(p_method text, p_url text, p_jwt text, p_body jsonb default null)
returns extensions.http_response language sql as $$
  select extensions.http((p_method, 'https://kqlrbkgiedrkhzthbqxk.supabase.co/functions/v1/api' || p_url,
    array[extensions.http_header('Authorization', 'Bearer ' || p_jwt), extensions.http_header('x-timezone', 'Asia/Karachi')],
    case when p_body is null then null else 'application/json' end,
    case when p_body is null then null else p_body::text end)::extensions.http_request)
$$;

create or replace function pg_temp.talk(p_part int)
returns table (said text, ok boolean, status int, ms int, answer text, action jsonb, plan text)
language plpgsql as $$
declare
  v_today date := (now() at time zone 'Asia/Karachi')::date;
  v_jwt   text;
  v_state jsonb;
  v_day   text;  -- tomorrow's class
  v_note  text;  -- a reminder of their own, in 15 minutes
  v_about jsonb;
  v_hist  jsonb := '[]'::jsonb;
  v_pend  jsonb;
  v_turns jsonb;
  t       jsonb;
  t0      timestamptz;
  r       extensions.http_response;
  b       jsonb;
begin
  perform extensions.http_set_curlopt('CURLOPT_TIMEOUT_MS', '50000');
  r := pg_temp.call('POST', '/auth/sign-up', '', jsonb_build_object('email', 'talk-' || encode(extensions.gen_random_bytes(5), 'hex') || '@example.com',
         'password', encode(extensions.gen_random_bytes(18), 'hex'), 'name', 'Abdullah'));
  v_jwt := pg_temp.j(r.content) ->> 'jwt';
  if v_jwt is null then said := 'sign up'; ok := false; status := r.status; answer := left(r.content, 200); return next; return; end if;

  begin
    perform pg_temp.call('GET', '/state', v_jwt);
    perform pg_temp.call('PATCH', '/profile', v_jwt, jsonb_build_object('language', case when p_part = 2 then 'en' else 'ur-Latn' end));
    perform pg_temp.call('POST', '/commitments', v_jwt, '{"title":"Training class","weekdays":[0,1,2,3,4,5,6],"start_time":"14:00","duration_min":180}');
    perform pg_temp.call('POST', '/goals', v_jwt, jsonb_build_object('title', 'Cloud Data Engineering labs', 'deadline', (v_today + 40)::text,
      'rule', '{"weekdays":[0,1,2,3,4,5,6],"start_time":"20:00","duration_min":60}'::jsonb));
    v_state := pg_temp.j((pg_temp.call('GET', '/state', v_jwt)).content);
    select x ->> 'id' into v_day from jsonb_array_elements(v_state -> 'blocks') x
     where x ->> 'title' = 'Training class' and ((x ->> 'starts_at')::timestamptz at time zone 'Asia/Karachi')::date = v_today + 1;

    if p_part >= 5 then
      r := pg_temp.call('POST', '/reminders', v_jwt, jsonb_build_object('title', 'Dawa khana', 'mode', 'call',
             'at_time', to_char((now() + interval '15 minutes') at time zone 'Asia/Karachi', 'HH24:MI'),
             'on_date', to_char((now() + interval '15 minutes') at time zone 'Asia/Karachi', 'YYYY-MM-DD')));
      v_note := coalesce(pg_temp.j(r.content) ->> 'reminder_id', pg_temp.j(r.content) ->> 'id');
    end if;

    v_about := case p_part
      when 1 then '{"about":"day"}'::jsonb
      when 2 then '{"about":"note","title":"Take the medicine"}'::jsonb
      when 3 then jsonb_build_object('about', 'block', 'block_id', v_day)
      when 5 then jsonb_build_object('about', 'note', 'title', 'Dawa khana', 'reminder_id', v_note)
      when 6 then jsonb_build_object('about', 'note', 'title', 'Dawa khana', 'reminder_id', v_note)
      else '{"about":"test"}'::jsonb end;
    v_turns := case p_part
      when 1 then jsonb_build_array(
        jsonb_build_object('say', 'Kal ka schedule bata do', 'type', 'plan', 'date', (v_today + 1)::text),
        jsonb_build_object('say', 'Kal ki class chaar baje kar do', 'type', 'move', 'has', 'class 16:00'),
        -- no day: the next time the clock shows ten, although the talk was about tomorrow
        jsonb_build_object('say', 'Aur mujhe raat das baje call karna, ammi ko phone karna hai', 'type', 'remind', 'has', 'reminder 22:00 call "%ammi',
          'date', (v_today + case when (now() at time zone 'Asia/Karachi')::time < '22:00' then 0 else 1 end)::text))
      when 2 then jsonb_build_array(
        jsonb_build_object('say', 'Okay, what do I have today?', 'type', 'plan', 'date', v_today::text),
        jsonb_build_object('say', 'Good. Remind me about the medicine again in 15 minutes', 'type', 'remind,snooze', 'has', 'reminder'),
        jsonb_build_object('say', 'No, that is all, thank you', 'type', 'none,done', 'ends', true))
      when 3 then jsonb_build_array(
        jsonb_build_object('say', 'Kal class nahi hai, is ko cancel kar do', 'type', 'skip,change', 'has', 'no class'),
        jsonb_build_object('say', 'Har Monday aur Thursday raat 9 baje Python seekhna hai, ek mahine tak, goal bana do', 'type', 'change', 'has', 'goal Python'))
      when 5 then jsonb_build_array(
        -- "anything else?" is fine, but then a "no" is the end
        jsonb_build_object('say', 'Haan, main ne dawa kha li hai', 'type', 'done', 'finished', true, 'ends', 'or asks'),
        jsonb_build_object('say', 'Nahi, bas, shukriya', 'type', 'none,done', 'ends', true))
      when 6 then jsonb_build_array(
        jsonb_build_object('say', 'Abhi nahi, das minute baad dobara call karna', 'type', 'remind', 'has', '" 0'),
        jsonb_build_object('say', 'Nahi, bas yehi, shukriya', 'type', 'none,done', 'ends', true))
      else jsonb_build_array(
        jsonb_build_object('say', 'What is on my plan today?', 'type', 'plan', 'date', v_today::text)) end;

    for t in select value from jsonb_array_elements(v_turns) loop
      if said is not null then perform pg_sleep(2); end if; -- a person answers after a moment
      t0 := clock_timestamp();
      r := pg_temp.call('POST', '/call/turn', v_jwt, jsonb_strip_nulls(v_about || jsonb_build_object('history', v_hist, 'said', t ->> 'say', 'pending', v_pend)));
      b := pg_temp.j(r.content);
      said := t ->> 'say'; status := r.status; ms := (extract(epoch from clock_timestamp() - t0) * 1000)::int;
      answer := coalesce(b -> 'reply' ->> 'text', left(r.content, 200)) || ' | ' || coalesce(b -> 'reply' ->> 'voice', '');
      action := jsonb_strip_nulls(b -> 'action') || jsonb_build_object('saved', b -> 'changed', 'hangs_up', b -> 'end_call');
      v_pend := b -> 'pending';
      v_hist := v_hist || jsonb_build_array(jsonb_build_object('who', 'user', 'text', said), jsonb_build_object('who', 'agent', 'text', coalesce(b -> 'reply' ->> 'text', '')));

      v_state := pg_temp.j((pg_temp.call('GET', '/state', v_jwt)).content);
      plan := (select string_agg(p, '; ') from (
        select 'class ' || to_char((x ->> 'starts_at')::timestamptz at time zone 'Asia/Karachi', 'HH24:MI') as p from jsonb_array_elements(v_state -> 'blocks') x
         where x ->> 'title' = 'Training class' and x ->> 'status' not in ('cancelled', 'skipped') and ((x ->> 'starts_at')::timestamptz at time zone 'Asia/Karachi')::date = v_today + 1
        union all select 'reminder ' || left(x ->> 'at_time', 5) || ' ' || (x ->> 'mode') || ' "' || (x ->> 'title') || '"' || coalesce(' ' || (x ->> 'call_lead_min'), '') from jsonb_array_elements(v_state -> 'reminders') x
        union all select 'goal ' || (x ->> 'title') || ' ' || (x -> 'rule' ->> 'start_time') || ' ' || (x -> 'rule' ->> 'weekdays') || ' until ' || (x ->> 'deadline') from jsonb_array_elements(v_state -> 'goals') x
         where x ->> 'title' <> 'Cloud Data Engineering labs') q);
      ok := r.status = 200 and (action ->> 'type') = any (string_to_array(t ->> 'type', ','))
            and (t ->> 'date' is null or action ->> 'date' is not distinct from t ->> 'date')
            and (t ->> 'has' is null or case when t ->> 'has' = 'no class' then coalesce(plan, '') not like '%class%' else coalesce(plan, '') ilike '%' || (t ->> 'has') || '%' end)
            and (t ->> 'finished' is null or (b -> 'action' ->> 'finished')::boolean)
            and (t ->> 'ends' is null or (b ->> 'end_call')::boolean or (t ->> 'ends' = 'or asks' and answer ~ '[?؟]'));
      return next;
      exit when (b ->> 'end_call')::boolean; -- they hung up
    end loop;
  exception when others then
    said := coalesce(said, '') || ' (stopped)'; ok := false; answer := sqlerrm; return next;
  end;

  r := pg_temp.call('DELETE', '/account', v_jwt);
  said := 'account deleted'; ok := r.status = 200; status := r.status; ms := null; answer := null; action := null; plan := null; return next;
end $$;

-- The assistant's page: a sentence goes on from the plan on the screen, and only the yes saves it.
create or replace function pg_temp.chat(p_part int)
returns table (said text, ok boolean, status int, ms int, answer text, cards text[])
language plpgsql as $$
declare
  v_jwt   text;
  v_run   text;
  v_all   jsonb;
  v_turns jsonb := case p_part
    when 1 then '[{"say": "Gym tomorrow at 7 pm for an hour", "cards": ["Gym 19:00"]},
                  {"say": "No, make it 8", "cards": ["Gym 20:00"]},
                  {"say": "Yes, and remind me to buy milk tomorrow at 5 pm", "cards": ["Gym 20:00", "%milk% 17:00"]}]'
    else        '[{"say": "Kal shaam 7 baje gym hai, ek ghante ka", "cards": ["%gym% 19:00"]},
                  {"say": "aur kal dopahar 3 baje doctor ke paas jana hai, aadha ghanta", "cards": ["%gym% 19:00", "%do_tor% 15:00"]},
                  {"say": "gym rehne do", "cards": ["%do_tor% 15:00"]}]' end;
  t       jsonb;
  t0      timestamptz;
  r       extensions.http_response;
  b       jsonb;
begin
  perform extensions.http_set_curlopt('CURLOPT_TIMEOUT_MS', '50000');
  r := pg_temp.call('POST', '/auth/sign-up', '', jsonb_build_object('email', 'talk-' || encode(extensions.gen_random_bytes(5), 'hex') || '@example.com',
         'password', encode(extensions.gen_random_bytes(18), 'hex'), 'name', 'Abdullah'));
  v_jwt := pg_temp.j(r.content) ->> 'jwt';
  if v_jwt is null then said := 'sign up'; ok := false; status := r.status; answer := left(r.content, 200); return next; return; end if;

  begin
    perform pg_temp.call('GET', '/state', v_jwt);
    perform pg_temp.call('PATCH', '/profile', v_jwt, jsonb_build_object('language', case when p_part = 1 then 'en' else 'ur-Latn' end));

    for t in select value from jsonb_array_elements(v_turns) loop
      t0 := clock_timestamp();
      r := pg_temp.call('POST', '/assistant/plan', v_jwt, jsonb_strip_nulls(jsonb_build_object('text', t ->> 'say', 'run_id', v_run)));
      b := pg_temp.j(r.content);
      said := t ->> 'say'; status := r.status; ms := (extract(epoch from clock_timestamp() - t0) * 1000)::int;
      answer := coalesce(b ->> 'reply_text', left(r.content, 200));
      v_run := coalesce(b ->> 'run_id', v_run);
      v_all := (select jsonb_agg(x -> 'index') from jsonb_array_elements(b -> 'actions') x where x ->> 'status' = 'ok');
      cards := array(select coalesce(x ->> 'title', x ->> 'summary') || ' ' || coalesce(x ->> 'local_start_time', to_char((x ->> 'starts_at')::timestamptz at time zone 'Asia/Karachi', 'HH24:MI'), '?')
                       from jsonb_array_elements(b -> 'actions') x);
      ok := r.status = 200 and cardinality(cards) = jsonb_array_length(t -> 'cards')
            and not exists (select 1 from jsonb_array_elements_text(t -> 'cards') want where not exists (select 1 from unnest(cards) c where c ilike want));
      return next;
    end loop;

    said := '(nothing is saved before the yes)'; ms := null; answer := null;
    b := pg_temp.j((pg_temp.call('GET', '/state', v_jwt)).content);
    cards := array(select x ->> 'title' from jsonb_array_elements((b -> 'blocks') || (b -> 'reminders')) x);
    ok := cards = '{}';
    return next;

    r := pg_temp.call('POST', '/assistant/apply', v_jwt, jsonb_build_object('run_id', v_run, 'indexes', v_all));
    b := pg_temp.j((pg_temp.call('GET', '/state', v_jwt)).content);
    said := '(yes)'; status := r.status; answer := left(r.content, 160);
    cards := array(select (x ->> 'title') || ' ' || to_char((x ->> 'starts_at')::timestamptz at time zone 'Asia/Karachi', 'HH24:MI') from jsonb_array_elements(b -> 'blocks') x)
          || array(select (x ->> 'title') || ' ' || left(x ->> 'at_time', 5) from jsonb_array_elements(b -> 'reminders') x);
    ok := r.status = 200 and cardinality(cards) = jsonb_array_length(t -> 'cards')
          and not exists (select 1 from jsonb_array_elements_text(t -> 'cards') want where not exists (select 1 from unnest(cards) c where c ilike want));
    return next;
  exception when others then
    said := coalesce(said, '') || ' (stopped)'; ok := false; answer := sqlerrm; return next;
  end;

  r := pg_temp.call('DELETE', '/account', v_jwt);
  said := 'account deleted'; ok := r.status = 200; status := r.status; ms := null; answer := null; cards := null; return next;
end $$;


-- "Later", "I'm busy", "not today" on the call before a session: understood without the AI, so at
-- once (under a second), and the session on the calendar moves with them.
create or replace function pg_temp.usual()
returns table (said text, ok boolean, status int, ms int, answer text, action text, starts text)
language plpgsql as $$
declare
  v_jwt   text;
  v_id    text;
  v_was   timestamptz;
  v_is    timestamptz;
  v_lang  text;
  t       jsonb;
  t0      timestamptz;
  r       extensions.http_response;
  b       jsonb;
begin
  perform extensions.http_set_curlopt('CURLOPT_TIMEOUT_MS', '30000');
  r := pg_temp.call('POST', '/auth/sign-up', '', jsonb_build_object('email', 'talk-' || encode(extensions.gen_random_bytes(5), 'hex') || '@example.com',
         'password', encode(extensions.gen_random_bytes(18), 'hex'), 'name', 'Abdullah'));
  v_jwt := pg_temp.j(r.content) ->> 'jwt';
  if v_jwt is null then said := 'sign up'; ok := false; status := r.status; answer := left(r.content, 200); return next; return; end if;

  begin
    perform pg_temp.call('GET', '/state', v_jwt);
    r := pg_temp.call('POST', '/commitments', v_jwt, jsonb_build_object('title', 'Physics chapter', 'focus', true, 'weekdays', '[]'::jsonb, 'duration_min', 30,
           'start_time', to_char((now() + interval '15 minutes') at time zone 'Asia/Karachi', 'HH24:MI'), 'one_off_date', ((now() + interval '15 minutes') at time zone 'Asia/Karachi')::date));
    select x ->> 'id', (x ->> 'starts_at')::timestamptz into v_id, v_was from jsonb_array_elements(pg_temp.j((pg_temp.call('GET', '/state', v_jwt)).content) -> 'blocks') x where x ->> 'title' = 'Physics chapter';

    for t in select value from jsonb_array_elements('[
      {"lang": "en",      "say": "Can we do it ten minutes later?", "type": "snooze", "moves": 10},
      {"lang": "en",      "say": "I''m busy right now",             "type": "none",   "moves": 0, "asks": true},
      {"lang": "ur-Latn", "say": "Main das minute baat karunga",    "type": "snooze", "moves": 10},
      {"lang": "ur-Latn", "say": "Kya hum pandra minute baad kar sakte hain?", "type": "snooze", "moves": 15},
      {"lang": "ur-Latn", "say": "Theek hai, main tayyar hoon",     "type": "none",   "moves": 0},
      {"lang": "ur-Latn", "say": "Aaj time nahi hai mere paas",     "type": "skip",   "moves": 0}]'::jsonb) loop
      if v_lang is distinct from t ->> 'lang' then
        v_lang := t ->> 'lang';
        perform pg_temp.call('PATCH', '/profile', v_jwt, jsonb_build_object('language', v_lang));
      end if;
      t0 := clock_timestamp();
      r := pg_temp.call('POST', '/call/turn', v_jwt, jsonb_build_object('about', 'block', 'block_id', v_id, 'said', t ->> 'say', 'history', jsonb_build_array(jsonb_build_object('who', 'agent',
             'text', case v_lang when 'en' then 'Physics chapter starts in 15 minutes. Are you ready?' else 'Physics chapter 15 minute mein shuru hai. Kya aap tayyar hain?' end))));
      b := pg_temp.j(r.content);
      said := t ->> 'say'; status := r.status; ms := (extract(epoch from clock_timestamp() - t0) * 1000)::int;
      answer := b -> 'reply' ->> 'text';
      action := concat_ws(' ', b -> 'action' ->> 'type', b -> 'action' ->> 'minutes', case when (b ->> 'end_call')::boolean then 'hangs up' end);
      select (x ->> 'starts_at')::timestamptz into v_is from jsonb_array_elements(pg_temp.j((pg_temp.call('GET', '/state', v_jwt)).content) -> 'blocks') x where x ->> 'id' = v_id;
      starts := to_char(v_was at time zone 'Asia/Karachi', 'HH24:MI') || ' -> ' || to_char(v_is at time zone 'Asia/Karachi', 'HH24:MI');
      ok := r.status = 200 and ms < 1000 and b -> 'action' ->> 'type' = t ->> 'type' and v_is - v_was = make_interval(mins => (t ->> 'moves')::int)
            and (t ->> 'asks' is null or (not (b ->> 'end_call')::boolean and answer like '%?'));
      v_was := v_is;
      return next;
    end loop;
  exception when others then
    said := coalesce(said, '') || ' (stopped)'; ok := false; answer := sqlerrm; return next;
  end;

  r := pg_temp.call('DELETE', '/account', v_jwt);
  said := 'account deleted'; ok := r.status = 200; status := r.status; ms := null; answer := null; action := null; starts := null; return next;
end $$;

select * from pg_temp.talk(1);
