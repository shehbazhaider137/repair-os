'use client';

/*
 * The quote totals block, on its own so the public status page doesn't pull in the staff lines table, menus and
 * inputs (Sprint 9: lighter public page). Re-exported from QuoteParts.
 */

import { Divider } from '@astryxdesign/core/Divider';
import { HStack } from '@astryxdesign/core/HStack';
import { Text } from '@astryxdesign/core/Text';
import { VStack } from '@astryxdesign/core/VStack';
import { totalsRows, type TotalsRow, type TotalsView } from '@/lib/totals';

export type Money = (minor: number) => string;

/**
 * Totals block (§3.5, decision M1): Subtotal (gross) / Discount / tax per rate / Total for exclusive
 * prices; Subtotal / Discount / Total then "Includes VAT 20%" for inclusive ones. The same rows on the
 * staff panel and the public page (`totalsRows`), and they always add up to the total.
 */
export function TotalsBlock({
  totals,
  money,
  locale,
  variant = 'staff',
  width = 360,
}: {
  totals: TotalsView;
  money: Money;
  locale: string;
  variant?: 'staff' | 'customer';
  width?: number | '100%';
}) {
  const row = (r: TotalsRow) => {
    const strong = r.kind === 'total';
    const muted = r.kind === 'included';
    const value = r.kind === 'discount' ? `−${money(r.amountMinor)}` : money(r.amountMinor);
    return (
      <HStack key={`${r.kind}:${r.label}`} gap={6} hAlign="between">
        <Text weight={strong ? 'semibold' : 'normal'} type={strong ? 'large' : 'body'} color={muted ? 'secondary' : undefined}>
          {r.label}
        </Text>
        <Text weight={strong ? 'semibold' : 'normal'} type={strong ? 'large' : 'body'} color={muted ? 'secondary' : undefined} hasTabularNumbers>
          {value}
        </Text>
      </HStack>
    );
  };
  const rows = totalsRows(totals, locale);
  const total = rows.findIndex((r) => r.kind === 'total');
  return (
    <VStack gap={1.5} width={width} as="section" aria-label="Totals">
      {rows.slice(0, total).map(row)}
      <Divider />
      {rows.slice(total).map(row)}
      {variant === 'staff' ? (
        <Text type="supporting" color="secondary">
          {`Prices ${totals.pricesIncludeTax ? 'include' : 'exclude'} tax. Tax rounded per line.`}
        </Text>
      ) : null}
    </VStack>
  );
}
