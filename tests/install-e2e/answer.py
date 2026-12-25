#!/usr/bin/env python3
"""Runs a command on a real terminal and answers its questions, the way a person at the keyboard would.

  answer.py [--log FILE] [--timeout S] ['PATTERN=>ANSWER' ...] -- COMMAND ARGS...

A question is a last line ending in ": " that has been still for 1.5 s. The first PATTERN (regex) found in it gives the
answer; any other question gets Enter (keep the suggested value). Exits with the command's own exit code; 124 on timeout.
"""
import os, pty, re, select, signal, sys, time

args = sys.argv[1:]
cut = args.index('--')
opts, cmd = args[:cut], args[cut + 1:]
log, limit, rules = None, 3600.0, []
while opts:
    o = opts.pop(0)
    if o == '--log':
        log = open(opts.pop(0), 'wb')
    elif o == '--timeout':
        limit = float(opts.pop(0))
    else:
        pat, ans = o.split('=>', 1)
        rules.append((re.compile(pat), ans))

pid, fd = pty.fork()
if pid == 0:
    os.execvp(cmd[0], cmd)

tail, last, start, asked = b'', time.time(), time.time(), 0
while True:
    ready, _, _ = select.select([fd], [], [], 0.5)
    if ready:
        try:
            data = os.read(fd, 65536)
        except OSError:  # the command closed the terminal
            break
        if not data:
            break
        os.write(1, data)
        if log:
            log.write(data)
            log.flush()
        tail, last = (tail + data)[-4000:], time.time()
        continue
    if time.time() - start > limit:
        print(f'\n[answer.py] no end after {limit:.0f} s', file=sys.stderr)
        os.kill(pid, signal.SIGKILL)
        os.waitpid(pid, 0)
        sys.exit(124)
    line = re.sub(r'\x1b\[[0-9;]*m', '', tail.decode('utf8', 'replace')).replace('\r', '\n').split('\n')[-1]
    if line.endswith(': ') and time.time() - last > 1.5:
        asked += 1
        if asked > 80:
            print('\n[answer.py] more than 80 questions: it is asking in circles', file=sys.stderr)
            os.kill(pid, signal.SIGKILL)
            os.waitpid(pid, 0)
            sys.exit(125)
        ans = next((a for p, a in rules if p.search(line)), '')
        os.write(fd, ans.encode() + b'\n')
        tail, last = b'', time.time()

_, status = os.waitpid(pid, 0)
sys.exit(os.waitstatus_to_exitcode(status) if os.WIFEXITED(status) else 1)
