/**
 * Row locks in ONE order (packages/db/README.md, "Lock order"). Moved to @repairos/db in Sprint 8 (PERF-10) so the
 * worker's import runner takes the same locks; re-exported here for the API.
 */
export {
  lockCustomers,
  lockCustomersKeyShare,
  lockDevices,
  lockInitialStatus,
  lockInvoices,
  lockProducts,
  lockPurchaseOrder,
  lockPurchaseOrderLines,
  lockRegisterSession,
  lockRegisters,
  lockSalesSettings,
  lockStatuses,
  lockStatusRows,
  lockStockCount,
  lockStockCountLines,
  lockSuppliers,
  lockTicketRow,
  lockTickets,
  lockTicketsInStatus,
} from '@repairos/db';
