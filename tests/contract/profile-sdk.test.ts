// The shared DeviceProfile builder must produce exactly what @jellyfin/sdk (and so Jellyfin 10.11) accepts:
// tsc checks the assignment to the SDK type; this test checks every enum-valued field against the SDK's runtime enums.
import { describe, expect, it } from 'vitest';
import type { DeviceProfile } from '@jellyfin/sdk/lib/generated-client/models/index.js';
import {
  CodecType, DlnaProfileType, EncodingContext, MediaStreamProtocol, ProfileConditionType, ProfileConditionValue, SubtitleDeliveryMethod, VideoRangeType,
} from '@jellyfin/sdk/lib/generated-client/models/index.js';
import { capsFromProbe, type ClientClass } from '../../shared/quality/caps';
import { buildDeviceProfile } from '../../shared/quality/profile';
import { deviceProfileFor } from '../../server/src/upstream/jellyfin';
import { PROBES } from '../fixtures/probes';

const vals = (e: object) => Object.values(e) as string[];

describe('DeviceProfile matches @jellyfin/sdk', () => {
  for (const cls of ['tizen', 'apple', 'chromium', 'generic'] as ClientClass[]) {
    it(`${cls}: every enum value is a valid SDK enum member`, () => {
      const caps = capsFromProbe(cls, PROBES[cls]);
      const p: DeviceProfile = buildDeviceProfile(caps); // compile-time shape check
      expect(deviceProfileFor(caps)).toEqual(p);
      for (const d of p.DirectPlayProfiles ?? []) expect(vals(DlnaProfileType)).toContain(d.Type);
      for (const t of p.TranscodingProfiles ?? []) {
        expect(vals(DlnaProfileType)).toContain(t.Type);
        expect(vals(MediaStreamProtocol)).toContain(t.Protocol);
        expect(vals(EncodingContext)).toContain(t.Context);
      }
      for (const c of p.CodecProfiles ?? []) {
        expect(vals(CodecType)).toContain(c.Type);
        for (const k of c.Conditions ?? []) {
          expect(vals(ProfileConditionType)).toContain(k.Condition);
          expect(vals(ProfileConditionValue)).toContain(k.Property);
          if (k.Property === 'VideoRangeType') for (const r of (k.Value ?? '').split('|')) expect(vals(VideoRangeType)).toContain(r);
        }
      }
      for (const s of p.SubtitleProfiles ?? []) expect(vals(SubtitleDeliveryMethod)).toContain(s.Method);
    });
  }
});
