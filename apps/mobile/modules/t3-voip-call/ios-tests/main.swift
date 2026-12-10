import Foundation

var failures = 0

func check(_ condition: Bool, _ message: String, line: Int = #line) {
  if !condition {
    failures += 1
    print("FAIL line \(line): \(message)")
  }
}

let id = "a7f3c1d2-5b6e-4f80-9a1b-2c3d4e5f6a7b"
let now = Date(timeIntervalSince1970: 1_800_000_000)
let payload: [AnyHashable: Any] = [
  "callId": id, "callerName": "Home", "callerThreadId": "thread-1", "environmentId": "env-1",
  "expiresAt": NSNumber(value: (now.timeIntervalSince1970 + 30) * 1000),
]

do {
  let call = IncomingCall(payload: payload)
  check(call?.callId == id && call?.uuid == UUID(uuidString: id), "the id keeps the server's spelling")
  check(call?.expiresAt == now.addingTimeInterval(30), "expiresAt reads Unix ms")
  check(call?.fields["expiresAt"] as? Double == (now.timeIntervalSince1970 + 30) * 1000, "events carry Unix ms")

  var iso = payload
  iso["expiresAt"] = "2027-01-15T08:00:30.250Z"
  let fractional = IncomingCall(payload: iso)?.expiresAt.timeIntervalSince(now) ?? 0
  check(abs(fractional - 30.25) < 0.001, "expiresAt reads ISO 8601 with fractions: \(fractional)")
  iso["expiresAt"] = "2027-01-15T08:00:30Z"
  check(IncomingCall(payload: iso)?.expiresAt == now.addingTimeInterval(30), "expiresAt reads ISO 8601 without fractions")

  for key in ["callId", "callerName", "callerThreadId", "environmentId", "expiresAt"] {
    var missing = payload
    missing[key] = nil
    check(IncomingCall(payload: missing) == nil, "a push without \(key) is malformed")
  }
  var blank = payload
  blank["callerName"] = "  "
  check(IncomingCall(payload: blank) == nil, "a blank caller is malformed")
  var badId = payload
  badId["callId"] = "not-a-uuid"
  check(IncomingCall(payload: badId) == nil, "a callId that isn't a UUID is malformed")
}

do {
  let call = IncomingCall(payload: payload)!
  let fresh = PushDisposition(payload: payload, now: now, live: [], seen: [])
  check(fresh == .ring(call), "a new call rings")

  let repeated = PushDisposition(payload: payload, now: now, live: [call.uuid], seen: [call.uuid])
  check(repeated == .reportAgain(call), "a repeat push for a ringing call reports the same id again")

  if case let .endAtOnce(uuid, caller, handle, missed) = PushDisposition(
    payload: payload, now: now, live: [], seen: [call.uuid])
  {
    check(uuid != call.uuid && caller == "Home" && handle == "thread-1" && !missed, "a call that already ended never rings again")
  } else {
    check(false, "a call that already ended is ended at once")
  }

  let late = PushDisposition(payload: payload, now: now.addingTimeInterval(31), live: [], seen: [])
  check(late == .endAtOnce(call.uuid, callerName: "Home", handle: "thread-1", missed: true), "an expired call is reported missed")

  if case let .endAtOnce(_, caller, handle, missed) = PushDisposition(
    payload: ["callId": id], now: now, live: [], seen: [])
  {
    check(caller == "T3 agent" && handle == nil && !missed, "a malformed push still reports a call")
  } else {
    check(false, "a malformed push is ended at once")
  }
}

do {
  let call = IncomingCall(payload: payload)!
  let ended = VoipEvent.ended(call, .declined).body
  check(ended["type"] as? String == "ended" && ended["reason"] as? String == "declined", "ended carries its reason")
  check(
    ended["callId"] as? String == id && ended["callerThreadId"] as? String == "thread-1"
      && ended["environmentId"] as? String == "env-1", "ended carries the push fields")
  let muted = VoipEvent.muted(call, true).body
  check(muted["type"] as? String == "muted" && muted["muted"] as? Bool == true, "muted carries the state")
  check(VoipEvent.audioActivated.body["type"] as? String == "audioActivated", "audio events name themselves")
}

print(failures == 0 ? "T3_VOIP_CALL_OK" : "T3_VOIP_CALL_FAILED \(failures)")
exit(failures == 0 ? 0 : 1)
