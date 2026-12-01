import React from 'react';
import { Platform } from 'react-native';

import { Notice, Page } from './ui';

/**
 * Where a record is once it is no longer here. A phone holds other people's records for a while and then lets
 * go of the older ones, so a screen can be open on one it no longer has; the company still has it, and the
 * office dashboard shows it. In a browser the words are a browser's: there is no phone there. They are one
 * sentence in two lines, split at its full stop: the notice's title, and under it where the record is.
 */
function goneTitle(): string {
  return Platform.OS === 'web' ? 'This record is no longer in this browser.' : 'This record is no longer on this phone.';
}
const WHERE_IT_IS = 'It is on the office dashboard.';

/**
 * What a detail screen shows in place of a record that is not here: its title, the way back, and where the
 * record is. The four detail screens all say it through this, so the words are written once.
 */
export function RecordGone({ title, onBack }: { title: string; onBack: () => void }) {
  return (
    <Page testID="record-gone" title={title} onBack={onBack}>
      <Notice tone="info" title={goneTitle()} body={WHERE_IT_IS} />
    </Page>
  );
}
