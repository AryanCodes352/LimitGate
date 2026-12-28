-- Shared prelude. Each script declares local algorithm before this file.
-- KEYS[1] = stable policy state; KEYS[2] = log events (SLIDING_LOG only).
-- ARGV = policy version, capacity, refillMilliPerSecond/windowMs, cost, request ID.
local function integer(value, lo, hi)
  local n = tonumber(value)
  if not n or n ~= math.floor(n) or n < lo or n > hi then
    error('LIMITGATE_INVALID_INTEGER')
  end
  return n
end
local function ceildiv(a, b)
  return math.floor((a + b - 1) / b)
end
local function fmt(n) return string.format('%.0f', n) end
local version = integer(ARGV[1], 1, 2147483647)
local capacity = integer(ARGV[2], 1, algorithm == 'SLIDING_LOG' and 10000 or 1000000)
local parameter = integer(ARGV[3], 1, algorithm == 'TOKEN_BUCKET' and 1000000000 or 86400000)
local cost = integer(ARGV[4], 1, capacity)
local request_id = ARGV[5]
if #ARGV ~= 5 or #KEYS ~= (algorithm == 'SLIDING_LOG' and 2 or 1) then
  error('LIMITGATE_INVALID_ARGUMENTS')
end
if algorithm == 'SLIDING_LOG' and (cost ~= 1 or not request_id or #request_id < 1 or #request_id > 128 or not string.match(request_id, '^[%w_-]+$')) then
  error('LIMITGATE_INVALID_LOG_REQUEST')
end
local key = KEYS[1]
local exists = redis.call('EXISTS', key) == 1
local meta = redis.call('HMGET', key, 'algorithm', 'version', 'capacity', 'parameter', 'last')
local t = redis.call('TIME')
local real_now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local now = real_now
if exists then
  if meta[1] ~= algorithm or tonumber(meta[2]) ~= version or tonumber(meta[3]) ~= capacity or tonumber(meta[4]) ~= parameter then
    error('LIMITGATE_POLICY_MISMATCH')
  end
  now = math.max(real_now, integer(meta[5], 0, 9007199254740991))
end
local function ttl(duration)
  return duration + 1000 + (now - real_now)
end
local function save(duration)
  redis.call('HSET', key, 'algorithm', algorithm, 'version', fmt(version), 'capacity', fmt(capacity), 'parameter', fmt(parameter), 'last', fmt(now))
  redis.call('PEXPIRE', key, fmt(ttl(duration)))
end
-- Result shape: allowed (0/1), whole remaining units, retry milliseconds, logical Redis time.
