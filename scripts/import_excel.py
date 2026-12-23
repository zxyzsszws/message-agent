#!/usr/bin/env python3
"""将开发数据 Excel 导入为零依赖运行时可直接读取的 server/seed-data.json。

用法：python3 scripts/import_excel.py [xlsx路径]
"""
import json
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import openpyxl

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_XLSX = next((ROOT / '.uploads').glob('*.xlsx'), None)
TZ = timezone(timedelta(hours=8))


def to_ms(value):
    if value is None:
        return None
    if isinstance(value, (int, float)):
        return int(value)
    if isinstance(value, str):
        value = datetime.fromisoformat(value.strip())
    return int(value.replace(tzinfo=TZ).timestamp() * 1000)


def clean(value):
    if value is None:
        return None
    if isinstance(value, str):
        s = value.strip()
        return s if s else None
    return value


def main():
    src = Path(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT_XLSX
    if not src:
        raise SystemExit('未找到 Excel 文件，请传入路径')
    wb = openpyxl.load_workbook(src, read_only=True, data_only=True)

    def table(sheet_name, keys):
        ws = wb[sheet_name]
        rows = ws.iter_rows(values_only=True)
        next(rows, None)
        out = []
        for r in rows:
            if r is None or all(v is None for v in r):
                continue
            out.append(dict(zip(keys, r[: len(keys)])))
        return out

    raw_users = table(
        'user',
        ['id', 'username', 'realName', 'department', 'position', 'role', 'leaderId', 'status'],
    )
    users = []
    for u in raw_users:
        uid = clean(u['id'])
        if not uid:
            continue
        users.append({
            'id': str(uid),
            'username': str(u['username']).strip(),
            'realName': str(u['realName']).strip(),
            'department': str(u['department']).strip(),
            'position': str(u['position']).strip(),
            'role': str(u['role']).strip(),
            'leaderId': clean(u['leaderId']),
            'status': int(u['status'] if u['status'] is not None else 1),
        })

    raw_convs = table(
        'conversation',
        ['id', 'name', 'conversationType', 'creatorId', 'createdAt', 'status'],
    )
    conversations = [
        {
            'id': str(c['id']),
            'name': clean(c['name']),
            'conversationType': int(c['conversationType']),
            'type': 'group' if int(c['conversationType']) == 3 else 'direct',
            'creatorId': clean(c['creatorId']),
            'createdAt': to_ms(c['createdAt']),
            'status': int(c['status'] if c['status'] is not None else 1),
        }
        for c in raw_convs
        if clean(c['id'])
    ]

    raw_members = table(
        'conversation_member',
        ['conversationId', 'userId', 'memberRole', 'displayName', 'joinedAt', 'leftAt'],
    )
    members = [
        {
            'conversationId': str(m['conversationId']),
            'userId': str(m['userId']),
            'memberRole': str(m['memberRole'] or 'member').strip(),
            'displayName': clean(m['displayName']),
            'joinedAt': to_ms(m['joinedAt']),
            'leftAt': to_ms(m['leftAt']),
        }
        for m in raw_members
        if clean(m['conversationId']) and clean(m['userId'])
    ]

    raw_msgs = table(
        'message',
        ['id', 'conversationId', 'senderId', 'sendTime', 'content', 'atUserIds', 'replyToMessageId'],
    )
    messages = []
    max_ts = 0
    for m in raw_msgs:
        if not clean(m['id']):
            continue
        at = clean(m['atUserIds'])
        at_ids = [x.strip() for x in str(at).split(',') if x.strip()] if at else []
        ts = to_ms(m['sendTime'])
        max_ts = max(max_ts, ts)
        messages.append({
            'id': str(m['id']),
            'conversationId': str(m['conversationId']),
            'senderId': str(m['senderId']),
            'createdAt': ts,
            'content': str(m['content'] or ''),
            'atUserIds': at_ids,
            'replyToMessageId': clean(m['replyToMessageId']),
        })
    messages.sort(key=lambda x: (x['createdAt'], x['id']))

    payload = {
        'meta': {
            'sourceFile': src.name,
            'timezone': 'Asia/Shanghai',
            'referenceTime': max_ts,
            'userCount': len(users),
            'conversationCount': len(conversations),
            'memberCount': len(members),
            'messageCount': len(messages),
        },
        'users': users,
        'conversations': conversations,
        'members': members,
        'messages': messages,
    }
    out_path = ROOT / 'server' / 'seed-data.json'
    out_path.write_text(json.dumps(payload, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')
    print(f'已生成 {out_path}：{len(users)} 用户、{len(conversations)} 会话、{len(members)} 成员关系、{len(messages)} 消息')


if __name__ == '__main__':
    main()
