import React from 'react';
import { Platform } from 'react-native';

import { TriangleAlert } from '../../components/icons';
import { PeriodSheet } from '../../components/PeriodSheet';
import { Notice, Page, Segmented } from '../../components/ui';
import { useSpans } from '../../components/useSpans';
import { WeekSheet } from '../../components/WeekSheet';
import { spanOf, SPAN_NAME, type SpanKind } from '../../domain/spans';
import { windowWords } from '../../domain/window';
import type { ScreenProps } from '../../navigation/types';
import { useStore } from '../../store/useStore';
import { fullName } from '../../util/format';
import { useNow } from '../../util/hooks';

/**
 * One employee's hours for payroll. A supervisor can add holiday, PTO and sick
 * hours here, and tap any day to see or correct its punches.
 */
export function PayrollEmployeeScreen({ navigation, route }: ScreenProps<'PayrollEmployee'>) {
  const now = useNow(60_000);
  const employee = useStore((s) => s.employees.find((e) => e.id === route.params.employeeId));
  // Opens on the same run of days the payroll list was showing.
  const { views, view, setView, span, setSpan, options } = useSpans(route.params.start, route.params.view);
  // A phone joined to its company holds the crew's time only so far back, and all of it only once it has read
  // every record: of a span it does not hold whole, the foot of the screen says so.
  const held = useStore((s) => windowWords(s, span.start, Platform.OS === 'web'));
  if (!employee) return null;
  return (
    <Page
      testID="payroll-employee"
      title={fullName(employee)}
      sub={employee.title}
      onBack={navigation.goBack}
      footer={held ? <Notice tone="warn" icon={TriangleAlert} title={held} /> : undefined}
    >
      <Segmented<SpanKind>
        testID="employee-view"
        value={view}
        onChange={setView}
        options={views.map((kind) => ({ value: kind, label: SPAN_NAME[kind] }))}
      />
      {view === 'week' ? (
        <WeekSheet employeeId={employee.id} weekStart={span.start} onWeek={(start) => setSpan(spanOf('week', start, options))} now={now} />
      ) : (
        <PeriodSheet employeeId={employee.id} span={span} onSpan={setSpan} now={now} canAddLeave />
      )}
    </Page>
  );
}
