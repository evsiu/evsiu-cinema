// Round 47 sports layout gate on the quiet day (?mockQuiet=1): nothing live anywhere. Its own file, named to sort far from
// r47-sports-layout.spec.ts, so CI's shards (contiguous runs of files) never carry both days: together they take ~45 min on one CI machine.
import { layoutGate } from './support/r47Gate';

layoutGate(true);
