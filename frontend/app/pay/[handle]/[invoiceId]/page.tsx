'use client';

import React, { use } from 'react';
import PublicPayView from '../../../components/PublicPayView';

export default function PayInvoicePage({
  params,
}: {
  params: Promise<{ handle: string; invoiceId: string }>;
}) {
  const { handle, invoiceId } = use(params);
  return <PublicPayView rawHandle={handle} initialInvoiceId={invoiceId} />;
}
