import type express from 'express';
import type {
  DepartmentName,
  FuelLedgerEntry,
  GeneratorAsset,
  GoodsReceivedNote,
  HousekeepingInventoryItem,
  HousekeepingItemCategory,
  HousekeepingWriteOffRequest,
  MaintenanceStoreCategory,
  MaintenanceStoreItem,
  MaintenanceStoreMovement,
  StaffRole,
} from '../src/types/hotel.ts';
import { sanitizePlainText, type AuthedRequest } from './auth.ts';
import {
  generateNextGrnNumber,
  recordSecurityAudit,
  withTransaction,
} from './db.ts';
import { getLagosDateString, getLagosShiftDateFromIso } from './time.ts';

const ALL_DEPARTMENTS: DepartmentName[] = [
  'Accommodation',
  'Front Desk',
  'Restaurant',
  'Bar',
  'Laundry',
  'Housekeeping',
  'Inventory',
  'Maintenance',
  'Finance',
  'Events/Hall',
  'Other Services',
];

const MAINTENANCE_STORE_CATEGORIES: MaintenanceStoreCategory[] = [
  'Hardware',
  'Fuel',
  'Gas',
  'Electrical',
  'Plumbing',
  'HVAC & Cooling',
  'Paints & Civil',
  'Tools',
  'Spare Parts',
  'Other',
];

const HOUSEKEEPING_CATEGORIES: HousekeepingItemCategory[] = [
  'Linen & Bedding',
  'Pillows & Cases',
  'Beds & Mattresses',
  'Furniture & Tables',
  'Towels & Bath',
  'Guest Amenities',
  'Curtains & Decor',
  'Cleaning Supplies',
];

const HOUSEKEEPING_WRITE_OFF_REASONS: HousekeepingWriteOffRequest['reason'][] = [
  'Damaged / Torn',
  'Worn Out',
  'Stained Beyond Recovery',
  'Lost / Missing',
  'Broken Furniture',
  'Expired Amenity',
];

type RequireStaffFn = (
  roles?: StaffRole[]
) => (req: AuthedRequest, res: express.Response, next: express.NextFunction) => void;

export function registerModuleRoutes(
  router: express.Router,
  requireStaff: RequireStaffFn
): void {
  // ---------------------------------------------------------------------------
  // 1. UNIT / DEPARTMENT ON-OFF TOGGLES (SUPER ADMINISTRATOR & ICT)
  // ---------------------------------------------------------------------------
  router.patch(
    '/staff/branches/:id/departments',
    requireStaff(['Super Administrator', 'ICT']),
    async (req: AuthedRequest, res) => {
      const actor = req.staffUser!;
      const targetBranchId = String(req.params.id || '').trim();
      if (
        actor.role === 'ICT' &&
        targetBranchId !== (actor.branchId || 'br_vi')
      ) {
        res.status(403).json({
          error: 'ICT can only enable or disable departments for their assigned branch.',
        });
        return;
      }

      const { department, enabled, reason, enabledDepartments } = req.body ?? {};

      try {
        const branch = await withTransaction((db) => {
          const target = db.branches.find((b) => b.id === targetBranchId);
          if (!target) throw new Error('Branch not found.');
          if (!Array.isArray(target.enabledDepartments)) {
            target.enabledDepartments = [...ALL_DEPARTMENTS];
          }
          if (!target.departmentStatusMeta) {
            target.departmentStatusMeta = {};
          }
          const nowIso = new Date().toISOString();
          let summary = '';

          if (department !== undefined) {
            if (!ALL_DEPARTMENTS.includes(department as DepartmentName)) {
              throw new Error(`Unknown department "${String(department)}".`);
            }
            const dept = department as DepartmentName;
            const turnOn = Boolean(enabled);
            if (turnOn) {
              if (!target.enabledDepartments.includes(dept)) {
                target.enabledDepartments.push(dept);
              }
            } else {
              target.enabledDepartments = target.enabledDepartments.filter((d) => d !== dept);
            }
            target.departmentStatusMeta[dept] = {
              enabled: turnOn,
              updatedByName: actor.name,
              updatedAt: nowIso,
              ...(reason ? { reason: sanitizePlainText(reason, 200) } : {}),
            };
            summary = `${actor.name} turned ${turnOn ? 'ON' : 'OFF'} department "${dept}" for ${target.name}${reason ? ` (${sanitizePlainText(reason, 120)})` : ''}.`;
          } else if (Array.isArray(enabledDepartments)) {
            const validList = Array.from(
              new Set(
                enabledDepartments.filter((d: unknown): d is DepartmentName =>
                  ALL_DEPARTMENTS.includes(d as DepartmentName)
                )
              )
            );
            target.enabledDepartments = validList;
            for (const dept of ALL_DEPARTMENTS) {
              target.departmentStatusMeta[dept] = {
                enabled: validList.includes(dept),
                updatedByName: actor.name,
                updatedAt: nowIso,
              };
            }
            summary = `${actor.name} updated active departments for ${target.name} (${validList.length}/${ALL_DEPARTMENTS.length} enabled).`;
          } else {
            throw new Error('Provide either { department, enabled } or { enabledDepartments }.');
          }

          recordSecurityAudit(db, {
            actorStaffId: actor.id,
            actorName: actor.name,
            actorRole: actor.role,
            branchId: target.id,
            action: 'Branch Department Toggle Updated',
            resourceType: 'HotelBranch',
            resourceId: target.code,
            summary,
            ipAddress: req.ip,
          });
          return target;
        });
        res.json({ branch });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Unable to update department toggle.',
        });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // 2. MARKET LIST APPROVAL + INDIVIDUAL / BATCH GRN RECEIVING + AUDITOR APPROVAL
  // ---------------------------------------------------------------------------
  router.patch(
    '/staff/cost-control/market-lists/:id/status',
    requireStaff([
      'Super Administrator',
      'Administrator',
      'Cost Control',
      'Auditor',
      'General Manager',
      'Operations Manager',
    ]),
    async (req: AuthedRequest, res) => {
      const actor = req.staffUser!;
      const { status } = req.body ?? {};
      if (!['Verified by Cost Control', 'Approved'].includes(status)) {
        res.status(400).json({ error: 'Status must be "Verified by Cost Control" or "Approved".' });
        return;
      }

      try {
        const marketList = await withTransaction((db) => {
          const list = (db.marketLists || []).find((m) => m.id === req.params.id);
          if (!list) throw new Error('Market list not found.');
          if (list.status === 'Received') {
            throw new Error('This market list has already been completely received.');
          }
          const nowIso = new Date().toISOString();
          if (status === 'Verified by Cost Control') {
            list.status = 'Verified by Cost Control';
            list.verifiedByName = actor.name;
          } else {
            list.status = 'Approved';
            if (!list.verifiedByName) list.verifiedByName = actor.name;
            list.approvedByName = actor.name;
            list.approvedAt = nowIso;
          }

          recordSecurityAudit(db, {
            actorStaffId: actor.id,
            actorName: actor.name,
            actorRole: actor.role,
            branchId: list.branchId || 'br_vi',
            action: `Market List ${status}`,
            resourceType: 'MarketListRecord',
            resourceId: list.listRef,
            summary: `${actor.name} marked market list ${list.listRef} (${list.title}) as ${status}.`,
            ipAddress: req.ip,
          });
          return list;
        });
        res.json({ marketList });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Unable to update market list status.',
        });
      }
    }
  );

  // Receive individual item or batch of items from an APPROVED Market List into a GRN pending Auditor approval
  router.post(
    '/staff/cost-control/market-lists/:id/receive-grn',
    requireStaff(['Super Administrator', 'Administrator', 'Inventory', 'Cost Control', 'Supervisor']),
    async (req: AuthedRequest, res) => {
      const actor = req.staffUser!;
      if (
        actor.role === 'Supervisor' &&
        actor.supervisorUnit !== 'Inventory & Store' &&
        actor.supervisorUnit !== 'Finance & Accounts'
      ) {
        res.status(403).json({
          error: 'Only Inventory, Cost Control, or Finance/Store Supervisors can receive market list GRNs.',
        });
        return;
      }

      const { lines, supplierName, notes } = req.body ?? {};
      if (!Array.isArray(lines) || lines.length === 0) {
        res.status(400).json({
          error: 'Select at least one market list item line and quantity to receive.',
        });
        return;
      }

      try {
        const outcome = await withTransaction((db) => {
          const list = (db.marketLists || []).find((m) => m.id === req.params.id);
          if (!list) throw new Error('Market list not found.');
          if (list.status !== 'Approved' && list.status !== 'Partially Received') {
            throw new Error(
              `Market list ${list.listRef} is "${list.status}". Only Approved or Partially Received market lists can be received via GRN.`
            );
          }

          if (!Array.isArray(db.goodsReceivedNotes)) db.goodsReceivedNotes = [];
          const nowIso = new Date().toISOString();
          const grnNumber = generateNextGrnNumber(db);
          const grnLines: GoodsReceivedNote['items'] = [];
          let totalUnits = 0;
          let totalValueNgn = 0;

          for (const rawLine of lines) {
            const idx = Number(rawLine.lineIndex);
            if (!Number.isInteger(idx) || idx < 0 || idx >= list.items.length) {
              throw new Error(`Invalid market list line index: ${rawLine.lineIndex}`);
            }
            const mlItem = list.items[idx];
            const alreadyReceived = Number(mlItem.receivedQty || 0);
            const alreadyPending = Number(mlItem.pendingQty || 0);
            const remaining = Math.max(0, Number((mlItem.qty - alreadyReceived - alreadyPending).toFixed(2)));
            const receiveQty = Number(rawLine.quantity);

            if (!Number.isFinite(receiveQty) || receiveQty <= 0) {
              throw new Error(`Quantity to receive for "${mlItem.itemName}" must be greater than zero.`);
            }
            if (receiveQty > remaining + 0.0001) {
              throw new Error(
                `Cannot receive ${receiveQty} ${mlItem.unit} of "${mlItem.itemName}". Remaining receivable quantity is ${remaining} ${mlItem.unit} (ordered: ${mlItem.qty}, received: ${alreadyReceived}, pending audit: ${alreadyPending}).`
              );
            }

            const unitCost =
              rawLine.actualUnitCostNgn !== undefined && Number(rawLine.actualUnitCostNgn) >= 0
                ? Math.round(Number(rawLine.actualUnitCostNgn))
                : Math.round(Number(mlItem.actualPaidPriceNgn || mlItem.marketPriceNgn || 0));
            const lineTotal = Math.round(receiveQty * unitCost);

            const matchedInv = mlItem.inventoryItemId
              ? db.inventoryItems.find((i) => i.id === mlItem.inventoryItemId)
              : db.inventoryItems.find(
                  (i) =>
                    (i.branchId || 'br_vi') === (list.branchId || 'br_vi') &&
                    i.name.toLowerCase() === mlItem.itemName.toLowerCase()
                );

            const prevStock = matchedInv?.storeStock ?? matchedInv?.currentStock ?? 0;

            grnLines.push({
              itemId: matchedInv?.id || mlItem.inventoryItemId || '',
              sku: matchedInv?.sku || `MKT-${String(idx + 1).padStart(2, '0')}`,
              itemName: mlItem.itemName,
              department: list.department,
              unit: mlItem.unit,
              quantity: Number(receiveQty.toFixed(2)),
              unitCostNgn: unitCost,
              lineTotalNgn: lineTotal,
              previousStoreStock: prevStock,
              newStoreStock: prevStock + Number(receiveQty.toFixed(2)),
              marketListLineIndex: idx,
            });

            mlItem.pendingQty = Number((alreadyPending + receiveQty).toFixed(2));
            totalUnits += Number(receiveQty.toFixed(2));
            totalValueNgn += lineTotal;
          }

          const resolvedSupplier = sanitizePlainText(
            supplierName ||
              list.items[Number(lines[0].lineIndex)]?.supplierName ||
              'Market List Supplier',
            120
          );

          const grn: GoodsReceivedNote = {
            id: `grn_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
            grnNumber,
            branchId: list.branchId || 'br_vi',
            source: 'Market List',
            marketListId: list.id,
            marketListRef: list.listRef,
            supplierName: resolvedSupplier,
            receivedDate: getLagosDateString(),
            notes: sanitizePlainText(
              notes || `Market list receipt (${grnLines.length} item${grnLines.length === 1 ? '' : 's'}) awaiting Auditor approval`,
              240
            ),
            items: grnLines,
            totalUnits: Number(totalUnits.toFixed(2)),
            totalValueNgn: Math.round(totalValueNgn),
            status: 'Pending Auditor Approval',
            createdByStaffId: actor.id,
            createdByName: actor.name,
            createdAt: nowIso,
            auditTrail: [
              {
                id: `grna_${Date.now()}`,
                action: 'Submitted for Audit',
                actorStaffId: actor.id,
                actorName: actor.name,
                actorRole: actor.role,
                note: `Submitted ${grnLines.length} item(s) from ${list.listRef} (${totalUnits} units, ₦${totalValueNgn.toLocaleString('en-NG')}) for Auditor approval.`,
                createdAt: nowIso,
              },
            ],
          };

          db.goodsReceivedNotes.unshift(grn);
          if (!Array.isArray(list.receivedGrnRefs)) list.receivedGrnRefs = [];
          list.receivedGrnRefs.unshift(grnNumber);

          recordSecurityAudit(db, {
            actorStaffId: actor.id,
            actorName: actor.name,
            actorRole: actor.role,
            branchId: list.branchId || 'br_vi',
            action: 'Market List GRN Submitted',
            resourceType: 'GoodsReceivedNote',
            resourceId: grnNumber,
            summary: `${actor.name} received ${grnLines.length} line(s) from ${list.listRef} under ${grnNumber} (Pending Auditor Approval).`,
            ipAddress: req.ip,
          });

          return { grn, marketList: list };
        });
        res.status(201).json(outcome);
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Unable to create market list GRN.',
        });
      }
    }
  );

  // Auditor approves or rejects a Market List GRN
  router.post(
    '/staff/inventory/grn/:id/audit-review',
    requireStaff(['Auditor', 'Super Administrator']),
    async (req: AuthedRequest, res) => {
      const actor = req.staffUser!;
      const { decision, comment } = req.body ?? {};
      if (decision !== 'Approved' && decision !== 'Rejected') {
        res.status(400).json({ error: 'Decision must be "Approved" or "Rejected".' });
        return;
      }

      try {
        const grn = await withTransaction((db) => {
          const target = (db.goodsReceivedNotes || []).find((g) => g.id === req.params.id);
          if (!target) throw new Error('Goods Received Note not found.');
          if (target.status !== 'Pending Auditor Approval') {
            throw new Error(`GRN ${target.grnNumber} is "${target.status}", not pending Auditor approval.`);
          }

          const nowIso = new Date().toISOString();
          const cleanComment = sanitizePlainText(comment || '', 240);
          const list = target.marketListId
            ? (db.marketLists || []).find((m) => m.id === target.marketListId)
            : undefined;

          if (decision === 'Approved') {
            const shiftDate = getLagosShiftDateFromIso(nowIso);
            const openShift = db.shiftReports.find(
              (s) => s.staffId === actor.id && s.shiftDate === shiftDate && s.status === 'Open'
            );

            for (const line of target.items) {
              let inv = line.itemId
                ? db.inventoryItems.find((i) => i.id === line.itemId)
                : db.inventoryItems.find(
                    (i) =>
                      (i.branchId || 'br_vi') === (target.branchId || 'br_vi') &&
                      i.name.toLowerCase() === line.itemName.toLowerCase()
                  );

              if (!inv) {
                inv = {
                  id: `inv_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
                  branchId: target.branchId || 'br_vi',
                  sku: line.sku || `SKU-${Date.now().toString().slice(-5)}`,
                  name: line.itemName,
                  department: line.department,
                  unit: line.unit,
                  storeStock: 0,
                  departmentStock: 0,
                  currentStock: 0,
                  reorderLevel: 5,
                  departmentReorderLevel: 3,
                  unitCostNgn: line.unitCostNgn,
                };
                db.inventoryItems.push(inv);
                line.itemId = inv.id;
              }

              const prevStore = inv.storeStock ?? inv.currentStock ?? 0;
              const nextStore = Number((prevStore + line.quantity).toFixed(2));
              inv.storeStock = nextStore;
              inv.currentStock = nextStore;
              if (line.unitCostNgn > 0) inv.unitCostNgn = line.unitCostNgn;
              line.previousStoreStock = prevStore;
              line.newStoreStock = nextStore;

              db.inventoryMovements.unshift({
                id: `imv_grn_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
                branchId: target.branchId || 'br_vi',
                itemId: inv.id,
                itemName: inv.name,
                department: inv.department,
                location: 'Central Store',
                movementType: 'Restock',
                quantityDelta: line.quantity,
                previousStock: prevStore,
                newStock: nextStore,
                reference: target.grnNumber,
                supplierName: target.supplierName,
                unitCostNgn: line.unitCostNgn,
                notes: `Auditor approved Market List GRN (${target.marketListRef || target.grnNumber})${cleanComment ? ` — ${cleanComment}` : ''}`,
                staffId: actor.id,
                staffName: actor.name,
                shiftDate,
                shiftRef: openShift?.shiftRef || `24H-${shiftDate}`,
                issuedTo: 'Central Store',
                createdAt: nowIso,
              });

              if (list && typeof line.marketListLineIndex === 'number') {
                const mlLine = list.items[line.marketListLineIndex];
                if (mlLine) {
                  mlLine.pendingQty = Math.max(0, Number(((mlLine.pendingQty || 0) - line.quantity).toFixed(2)));
                  mlLine.receivedQty = Number(((mlLine.receivedQty || 0) + line.quantity).toFixed(2));
                  mlLine.inventoryItemId = inv.id;
                }
              }
            }

            if (list) {
              const allReceived = list.items.every(
                (it) => Number(it.receivedQty || 0) >= Number(it.qty) - 0.0001
              );
              list.status = allReceived ? 'Received' : 'Partially Received';
            }
            target.status = 'Approved';
          } else {
            // Release pending quantities so items can be re-received cleanly
            if (list) {
              for (const line of target.items) {
                if (typeof line.marketListLineIndex === 'number') {
                  const mlLine = list.items[line.marketListLineIndex];
                  if (mlLine) {
                    mlLine.pendingQty = Math.max(0, Number(((mlLine.pendingQty || 0) - line.quantity).toFixed(2)));
                  }
                }
              }
            }
            target.status = 'Rejected';
          }

          target.auditorApproval = {
            decision,
            actorStaffId: actor.id,
            actorName: actor.name,
            actorRole: actor.role,
            comment: cleanComment,
            resolvedAt: nowIso,
          };
          target.auditTrail.push({
            id: `grna_${Date.now()}_aud`,
            action: decision === 'Approved' ? 'Auditor Approved' : 'Auditor Rejected',
            actorStaffId: actor.id,
            actorName: actor.name,
            actorRole: actor.role,
            note: cleanComment || `GRN ${decision} by Auditor.`,
            createdAt: nowIso,
          });

          recordSecurityAudit(db, {
            actorStaffId: actor.id,
            actorName: actor.name,
            actorRole: actor.role,
            branchId: target.branchId || 'br_vi',
            action: `GRN ${decision} by Auditor`,
            resourceType: 'GoodsReceivedNote',
            resourceId: target.grnNumber,
            summary: `${actor.name} ${decision.toLowerCase()} GRN ${target.grnNumber} (${target.totalUnits} units, ₦${target.totalValueNgn.toLocaleString('en-NG')}).`,
            ipAddress: req.ip,
          });
          return target;
        });

        res.json({ grn });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Unable to review GRN.',
        });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // 3. MULTIPLE GENERATORS & AUTOMATED FUEL CONSUMPTION TRACKING
  // ---------------------------------------------------------------------------
  router.post(
    '/staff/maintenance/generators',
    requireStaff(['Super Administrator', 'Administrator', 'Supervisor']),
    async (req: AuthedRequest, res) => {
      const actor = req.staffUser!;
      if (actor.role === 'Supervisor' && actor.supervisorUnit !== 'Maintenance & Utilities') {
        res.status(403).json({ error: 'Only Maintenance & Utilities Supervisor or Admin can register generators.' });
        return;
      }
      const { name, ratedCapacityKva, fuelConsumptionLph, tankCapacityLiters, currentTankLiters, status, notes } =
        req.body ?? {};
      const cleanName = sanitizePlainText(name, 100);
      const lph = Number(fuelConsumptionLph);
      const kva = Number(ratedCapacityKva);
      const tankCap = Number(tankCapacityLiters);
      if (!cleanName || !Number.isFinite(lph) || lph <= 0) {
        res.status(400).json({ error: 'Generator name and positive rated fuel consumption (L/hr) are required.' });
        return;
      }

      try {
        const generator = await withTransaction((db) => {
          if (!Array.isArray(db.generators)) db.generators = [];
          if (!db.counters) (db as any).counters = {};
          if (typeof db.counters.generator !== 'number') {
            db.counters.generator = db.generators.length + 1;
          }
          const seq = db.counters.generator++;
          const created: GeneratorAsset = {
            id: `gen_${Date.now()}_${seq}`,
            branchId: actor.branchId || 'br_vi',
            code: `GEN-${String(seq).padStart(2, '0')}`,
            name: cleanName,
            ratedCapacityKva: Number.isFinite(kva) && kva > 0 ? Math.round(kva) : 60,
            fuelConsumptionLph: Number(lph.toFixed(2)),
            tankCapacityLiters: Number.isFinite(tankCap) && tankCap > 0 ? Math.round(tankCap) : 400,
            currentTankLiters: Math.max(0, Number(currentTankLiters || 0)),
            status: ['Standby', 'Running', 'Maintenance'].includes(status) ? status : 'Standby',
            totalRuntimeHours: 0,
            totalFuelDischargedLiters: 0,
            totalFuelConsumedCalculatedLiters: 0,
            notes: sanitizePlainText(notes || '', 240),
            createdAt: new Date().toISOString(),
          };
          db.generators.push(created);
          return created;
        });
        res.status(201).json({ generator });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Unable to add generator.',
        });
      }
    }
  );

  router.patch(
    '/staff/maintenance/generators/:id',
    requireStaff(['Super Administrator', 'Administrator', 'Supervisor']),
    async (req: AuthedRequest, res) => {
      const actor = req.staffUser!;
      if (actor.role === 'Supervisor' && actor.supervisorUnit !== 'Maintenance & Utilities') {
        res.status(403).json({ error: 'Only Maintenance & Utilities Supervisor or Admin can update generators.' });
        return;
      }
      const { name, ratedCapacityKva, fuelConsumptionLph, tankCapacityLiters, status, notes } = req.body ?? {};
      try {
        const generator = await withTransaction((db) => {
          const target = (db.generators || []).find((g) => g.id === req.params.id);
          if (!target) throw new Error('Generator not found.');
          if (name) target.name = sanitizePlainText(name, 100);
          if (ratedCapacityKva !== undefined && Number(ratedCapacityKva) > 0) {
            target.ratedCapacityKva = Math.round(Number(ratedCapacityKva));
          }
          if (fuelConsumptionLph !== undefined && Number(fuelConsumptionLph) > 0) {
            target.fuelConsumptionLph = Number(Number(fuelConsumptionLph).toFixed(2));
          }
          if (tankCapacityLiters !== undefined && Number(tankCapacityLiters) > 0) {
            target.tankCapacityLiters = Math.round(Number(tankCapacityLiters));
          }
          if (['Standby', 'Running', 'Maintenance'].includes(status)) {
            target.status = status;
          }
          if (notes !== undefined) target.notes = sanitizePlainText(notes, 240);
          return target;
        });
        res.json({ generator });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Unable to update generator.',
        });
      }
    }
  );

  router.post(
    '/staff/maintenance/fuel-ledger',
    requireStaff(['Super Administrator', 'Administrator', 'Supervisor']),
    async (req: AuthedRequest, res) => {
      const actor = req.staffUser!;
      if (actor.role === 'Supervisor' && actor.supervisorUnit !== 'Maintenance & Utilities') {
        res.status(403).json({ error: 'Only Maintenance & Utilities Supervisor or Admin can log fuel operations.' });
        return;
      }
      const {
        entryType,
        generatorId,
        quantityLiters,
        runtimeHours,
        unitCostNgn,
        supplierOrReceiver,
        invoiceRef,
        logDate,
        notes,
      } = req.body ?? {};

      if (!['Received', 'Discharged', 'Run Log'].includes(entryType)) {
        res.status(400).json({ error: 'Entry type must be Received, Discharged, or Run Log.' });
        return;
      }

      try {
        const result = await withTransaction((db) => {
          if (!Array.isArray(db.generators)) db.generators = [];
          if (!Array.isArray(db.fuelLedger)) db.fuelLedger = [];
          if (typeof db.centralFuelTankLiters !== 'number') db.centralFuelTankLiters = 0;
          if (!db.counters) (db as any).counters = {};
          if (typeof db.counters.fuelEntry !== 'number') {
            db.counters.fuelEntry = db.fuelLedger.length + 1;
          }
          const seq = db.counters.fuelEntry++;
          const nowIso = new Date().toISOString();
          const unitCost = Math.max(0, Math.round(Number(unitCostNgn || 0)));
          const entryRef = `FUL-2612-${String(seq).padStart(2, '0')}`;

          let opening = db.centralFuelTankLiters;
          let closing = opening;
          let qty = 0;
          let calcConsumption: number | undefined;
          let runHrs: number | undefined;
          let genRate: number | undefined;
          let genName: string | null = 'Central Fuel Tank';
          let resolvedGenId: string | null = null;
          let autoNote = sanitizePlainText(notes || '', 240);

          if (entryType === 'Received') {
            qty = Number(quantityLiters);
            if (!Number.isFinite(qty) || qty <= 0) {
              throw new Error('Fuel received quantity must be greater than zero.');
            }
            closing = Number((opening + qty).toFixed(2));
            db.centralFuelTankLiters = closing;
          } else if (entryType === 'Discharged') {
            const gen = db.generators.find((g) => g.id === generatorId);
            if (!gen) throw new Error('Select a valid generator (e.g., Generator 1 or Generator 2) to discharge fuel to.');
            qty = Number(quantityLiters);
            if (!Number.isFinite(qty) || qty <= 0) {
              throw new Error('Fuel discharged quantity must be greater than zero.');
            }
            if (qty > db.centralFuelTankLiters + 0.0001) {
              throw new Error(
                `Insufficient fuel in Central Fuel Tank (${db.centralFuelTankLiters.toFixed(1)} L available). Receive fuel first.`
              );
            }
            opening = db.centralFuelTankLiters;
            closing = Number((opening - qty).toFixed(2));
            db.centralFuelTankLiters = closing;
            gen.currentTankLiters = Number((gen.currentTankLiters + qty).toFixed(2));
            gen.totalFuelDischargedLiters = Number((gen.totalFuelDischargedLiters + qty).toFixed(2));
            resolvedGenId = gen.id;
            genName = gen.name;
          } else {
            // Run Log — AUTOMATIC fuel consumption calculation from generator's rated L/hr
            const gen = db.generators.find((g) => g.id === generatorId);
            if (!gen) throw new Error('Select the generator that ran (e.g., Generator 1 or Generator 2).');
            runHrs = Number(runtimeHours);
            if (!Number.isFinite(runHrs) || runHrs <= 0) {
              throw new Error('Runtime hours must be greater than zero.');
            }
            genRate = gen.fuelConsumptionLph;
            calcConsumption = Number((runHrs * gen.fuelConsumptionLph).toFixed(2));
            qty = calcConsumption;
            opening = gen.currentTankLiters;
            closing = Math.max(0, Number((opening - calcConsumption).toFixed(2)));
            const deficit = calcConsumption > opening ? Number((calcConsumption - opening).toFixed(2)) : 0;
            gen.currentTankLiters = closing;
            gen.totalRuntimeHours = Number((gen.totalRuntimeHours + runHrs).toFixed(2));
            gen.totalFuelConsumedCalculatedLiters = Number(
              (gen.totalFuelConsumedCalculatedLiters + calcConsumption).toFixed(2)
            );
            resolvedGenId = gen.id;
            genName = gen.name;
            autoNote = `Auto-calculated: ${runHrs} hrs × ${gen.fuelConsumptionLph} L/hr = ${calcConsumption} L${deficit > 0 ? ` (tank shortfall: ${deficit} L)` : ''}${autoNote ? ` — ${autoNote}` : ''}`;
          }

          const entry: FuelLedgerEntry = {
            id: `fuel_${Date.now()}_${seq}`,
            entryRef,
            branchId: actor.branchId || 'br_vi',
            entryType,
            logDate: logDate || getLagosDateString(),
            generatorId: resolvedGenId,
            generatorName: genName,
            quantityLiters: Number(qty.toFixed(2)),
            ...(runHrs !== undefined ? { runtimeHours: runHrs } : {}),
            ...(genRate !== undefined ? { fuelConsumptionRateLph: genRate } : {}),
            ...(calcConsumption !== undefined ? { calculatedConsumptionLiters: calcConsumption } : {}),
            openingTankLiters: opening,
            closingTankLiters: closing,
            unitCostNgn: unitCost,
            totalCostNgn: Math.round(qty * unitCost),
            supplierOrReceiver: sanitizePlainText(supplierOrReceiver || genName || 'Central Reserve', 120),
            invoiceRef: sanitizePlainText(invoiceRef || '', 80),
            notes: autoNote,
            recordedByStaffId: actor.id,
            recordedByName: actor.name,
            auditorVerified: false,
            createdAt: nowIso,
          };

          db.fuelLedger.unshift(entry);
          return { entry, centralFuelTankLiters: db.centralFuelTankLiters };
        });
        res.status(201).json(result);
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Unable to record fuel ledger entry.',
        });
      }
    }
  );

  router.patch(
    '/staff/maintenance/fuel-ledger/:id/verify',
    requireStaff(['Auditor', 'Super Administrator']),
    async (req: AuthedRequest, res) => {
      const actor = req.staffUser!;
      try {
        const entry = await withTransaction((db) => {
          const target = (db.fuelLedger || []).find((f) => f.id === req.params.id);
          if (!target) throw new Error('Fuel ledger entry not found.');
          target.auditorVerified = true;
          target.auditorVerifiedByName = actor.name;
          target.auditorVerifiedAt = new Date().toISOString();
          return target;
        });
        res.json({ entry });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Unable to verify fuel entry.',
        });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // 4. MAINTENANCE STORE (HARDWARE, FUEL, GAS, ELECTRICAL, PLUMBING, ETC.)
  // ---------------------------------------------------------------------------
  router.post(
    '/staff/maintenance/store/items',
    requireStaff(['Super Administrator', 'Administrator', 'Supervisor']),
    async (req: AuthedRequest, res) => {
      const actor = req.staffUser!;
      if (actor.role === 'Supervisor' && actor.supervisorUnit !== 'Maintenance & Utilities') {
        res.status(403).json({ error: 'Only Maintenance & Utilities Supervisor or Admin can manage Maintenance Store items.' });
        return;
      }
      const { id, name, category, unit, currentStock, reorderLevel, unitCostNgn, location, supplierName, notes } =
        req.body ?? {};
      const cleanName = sanitizePlainText(name, 120);
      if (!cleanName || !MAINTENANCE_STORE_CATEGORIES.includes(category)) {
        res.status(400).json({ error: 'Item name and a valid Maintenance Store category are required.' });
        return;
      }

      try {
        const item = await withTransaction((db) => {
          if (!Array.isArray(db.maintenanceStoreItems)) db.maintenanceStoreItems = [];
          const nowIso = new Date().toISOString();
          if (id) {
            const existing = db.maintenanceStoreItems.find((i) => i.id === id);
            if (!existing) throw new Error('Maintenance store item not found.');
            existing.name = cleanName;
            existing.category = category;
            existing.unit = sanitizePlainText(unit || existing.unit, 30);
            existing.reorderLevel = Math.max(0, Number(reorderLevel ?? existing.reorderLevel));
            existing.unitCostNgn = Math.max(0, Math.round(Number(unitCostNgn ?? existing.unitCostNgn)));
            existing.location = sanitizePlainText(location ?? existing.location, 100);
            existing.supplierName = sanitizePlainText(supplierName ?? existing.supplierName, 120);
            existing.notes = sanitizePlainText(notes ?? existing.notes, 240);
            existing.updatedAt = nowIso;
            return existing;
          }

          const seq = db.maintenanceStoreItems.length + 1;
          const catPrefix = String(category).replace(/[^A-Za-z]/g, '').slice(0, 3).toUpperCase();
          const created: MaintenanceStoreItem = {
            id: `mstore_${Date.now()}_${seq}`,
            branchId: actor.branchId || 'br_vi',
            sku: `MNT-${catPrefix}-${String(seq).padStart(2, '0')}`,
            name: cleanName,
            category,
            unit: sanitizePlainText(unit || 'Pieces', 30),
            currentStock: Math.max(0, Number(currentStock || 0)),
            reorderLevel: Math.max(0, Number(reorderLevel ?? 5)),
            unitCostNgn: Math.max(0, Math.round(Number(unitCostNgn || 0))),
            location: sanitizePlainText(location || 'Maintenance Store', 100),
            supplierName: sanitizePlainText(supplierName || 'Local Supplier', 120),
            notes: sanitizePlainText(notes || '', 240),
            updatedAt: nowIso,
          };
          db.maintenanceStoreItems.unshift(created);
          return created;
        });
        res.status(id ? 200 : 201).json({ item });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Unable to save Maintenance Store item.',
        });
      }
    }
  );

  router.post(
    '/staff/maintenance/store/movements',
    requireStaff(['Super Administrator', 'Administrator', 'Supervisor']),
    async (req: AuthedRequest, res) => {
      const actor = req.staffUser!;
      if (actor.role === 'Supervisor' && actor.supervisorUnit !== 'Maintenance & Utilities') {
        res.status(403).json({ error: 'Only Maintenance & Utilities Supervisor or Admin can move Maintenance Store stock.' });
        return;
      }
      const { itemId, movementType, quantity, unitCostNgn, issuedTo, supplierName, purchaseRequestRef, notes } =
        req.body ?? {};
      if (!['Receipt', 'Issue', 'Purchase Receipt', 'Adjustment'].includes(movementType)) {
        res.status(400).json({ error: 'Valid movementType is required (Receipt, Purchase Receipt, Issue, or Adjustment).' });
        return;
      }
      const qty = Number(quantity);
      if (!Number.isFinite(qty) || qty <= 0) {
        res.status(400).json({ error: 'Quantity must be greater than zero.' });
        return;
      }

      try {
        const result = await withTransaction((db) => {
          if (!Array.isArray(db.maintenanceStoreItems)) db.maintenanceStoreItems = [];
          if (!Array.isArray(db.maintenanceStoreMovements)) db.maintenanceStoreMovements = [];
          if (!db.counters) (db as any).counters = {};
          if (typeof db.counters.maintStoreMove !== 'number') {
            db.counters.maintStoreMove = db.maintenanceStoreMovements.length + 1;
          }
          const item = db.maintenanceStoreItems.find((i) => i.id === itemId);
          if (!item) throw new Error('Maintenance store item not found.');

          const prevStock = item.currentStock;
          let delta = qty;
          let nextStock = prevStock;

          if (movementType === 'Issue') {
            if (qty > prevStock + 0.0001) {
              throw new Error(`Insufficient stock for "${item.name}" (${prevStock} ${item.unit} available).`);
            }
            delta = -qty;
            nextStock = Number((prevStock - qty).toFixed(2));
          } else {
            delta = qty;
            nextStock = Number((prevStock + qty).toFixed(2));
          }

          item.currentStock = nextStock;
          const cost =
            unitCostNgn !== undefined && Number(unitCostNgn) >= 0
              ? Math.round(Number(unitCostNgn))
              : item.unitCostNgn;
          if ((movementType === 'Receipt' || movementType === 'Purchase Receipt') && cost > 0) {
            item.unitCostNgn = cost;
          }
          item.updatedAt = new Date().toISOString();

          const seq = db.counters.maintStoreMove++;
          const movement: MaintenanceStoreMovement = {
            id: `msmv_${Date.now()}_${seq}`,
            moveRef: `MSV-2612-${String(seq).padStart(2, '0')}`,
            branchId: item.branchId || actor.branchId || 'br_vi',
            itemId: item.id,
            itemName: item.name,
            category: item.category,
            movementType,
            quantityDelta: Number(delta.toFixed(2)),
            previousStock: prevStock,
            newStock: nextStock,
            unitCostNgn: cost,
            totalCostNgn: Math.round(qty * cost),
            issuedTo: sanitizePlainText(issuedTo || (movementType === 'Issue' ? 'Maintenance Job' : 'Maintenance Store'), 120),
            ...(supplierName ? { supplierName: sanitizePlainText(supplierName, 120) } : {}),
            ...(purchaseRequestRef ? { purchaseRequestRef: sanitizePlainText(purchaseRequestRef, 60) } : {}),
            notes: sanitizePlainText(notes || '', 240),
            staffId: actor.id,
            staffName: actor.name,
            createdAt: item.updatedAt,
          };
          db.maintenanceStoreMovements.unshift(movement);
          return { item, movement };
        });
        res.status(201).json(result);
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Unable to record Maintenance Store movement.',
        });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // 5. HOUSEKEEPING INVENTORY DASHBOARD & WRITE-OFF APPROVALS
  //    Approvers: Auditor, Operations Manager, General Manager (+ Super Admin)
  // ---------------------------------------------------------------------------
  router.post(
    '/staff/housekeeping/inventory/items',
    requireStaff([
      'Super Administrator',
      'Administrator',
      'Operations Manager',
      'General Manager',
      'Supervisor',
    ]),
    async (req: AuthedRequest, res) => {
      const actor = req.staffUser!;
      if (actor.role === 'Supervisor' && actor.supervisorUnit !== 'Housekeeping') {
        res.status(403).json({ error: 'Only Housekeeping Supervisor, Operations Manager, GM, or Admin can manage housekeeping inventory.' });
        return;
      }
      const {
        id,
        name,
        category,
        unit,
        storeStock,
        inUseStock,
        damagedStock,
        reorderLevel,
        unitValueNgn,
        condition,
        location,
        notes,
      } = req.body ?? {};
      const cleanName = sanitizePlainText(name, 120);
      if (!cleanName || !HOUSEKEEPING_CATEGORIES.includes(category)) {
        res.status(400).json({ error: 'Item name and a valid housekeeping category are required.' });
        return;
      }

      try {
        const item = await withTransaction((db) => {
          if (!Array.isArray(db.housekeepingInventoryItems)) db.housekeepingInventoryItems = [];
          const nowIso = new Date().toISOString();

          if (id) {
            const existing = db.housekeepingInventoryItems.find((i) => i.id === id);
            if (!existing) throw new Error('Housekeeping inventory item not found.');
            existing.name = cleanName;
            existing.category = category;
            existing.unit = sanitizePlainText(unit || existing.unit, 30);
            existing.storeStock = Math.max(0, Math.round(Number(storeStock ?? existing.storeStock)));
            existing.inUseStock = Math.max(0, Math.round(Number(inUseStock ?? existing.inUseStock)));
            existing.damagedStock = Math.max(0, Math.round(Number(damagedStock ?? existing.damagedStock)));
            existing.totalStock = existing.storeStock + existing.inUseStock + existing.damagedStock;
            existing.reorderLevel = Math.max(0, Math.round(Number(reorderLevel ?? existing.reorderLevel)));
            existing.unitValueNgn = Math.max(0, Math.round(Number(unitValueNgn ?? existing.unitValueNgn)));
            if (['Good', 'Fair', 'Needs Replacement'].includes(condition)) {
              existing.condition = condition;
            }
            existing.location = sanitizePlainText(location ?? existing.location, 120);
            existing.notes = sanitizePlainText(notes ?? existing.notes, 240);
            existing.updatedAt = nowIso;
            return existing;
          }

          const sStock = Math.max(0, Math.round(Number(storeStock || 0)));
          const uStock = Math.max(0, Math.round(Number(inUseStock || 0)));
          const dStock = Math.max(0, Math.round(Number(damagedStock || 0)));
          const seq = db.housekeepingInventoryItems.length + 1;
          const prefix = String(category).replace(/[^A-Za-z]/g, '').slice(0, 3).toUpperCase();
          const created: HousekeepingInventoryItem = {
            id: `hki_${Date.now()}_${seq}`,
            branchId: actor.branchId || 'br_vi',
            code: `HK-${prefix}-${String(seq).padStart(2, '0')}`,
            name: cleanName,
            category,
            unit: sanitizePlainText(unit || 'Pieces', 30),
            totalStock: sStock + uStock + dStock,
            inUseStock: uStock,
            storeStock: sStock,
            damagedStock: dStock,
            writtenOffTotal: 0,
            reorderLevel: Math.max(0, Math.round(Number(reorderLevel ?? 10))),
            unitValueNgn: Math.max(0, Math.round(Number(unitValueNgn || 0))),
            condition: ['Good', 'Fair', 'Needs Replacement'].includes(condition) ? condition : 'Good',
            location: sanitizePlainText(location || 'Main Housekeeping Store', 120),
            notes: sanitizePlainText(notes || '', 240),
            updatedAt: nowIso,
          };
          db.housekeepingInventoryItems.unshift(created);
          return created;
        });
        res.status(id ? 200 : 201).json({ item });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Unable to save housekeeping item.',
        });
      }
    }
  );

  router.post(
    '/staff/housekeeping/inventory/adjust',
    requireStaff([
      'Super Administrator',
      'Administrator',
      'Operations Manager',
      'General Manager',
      'Supervisor',
    ]),
    async (req: AuthedRequest, res) => {
      const actor = req.staffUser!;
      const { itemId, action, quantity } = req.body ?? {};
      const qty = Math.round(Number(quantity));
      if (!Number.isFinite(qty) || qty <= 0) {
        res.status(400).json({ error: 'Quantity must be a positive whole number.' });
        return;
      }

      try {
        const item = await withTransaction((db) => {
          const target = (db.housekeepingInventoryItems || []).find((i) => i.id === itemId);
          if (!target) throw new Error('Housekeeping item not found.');
          switch (action) {
            case 'restock':
              target.storeStock += qty;
              break;
            case 'issue_to_rooms':
              if (qty > target.storeStock) throw new Error(`Only ${target.storeStock} ${target.unit} in store.`);
              target.storeStock -= qty;
              target.inUseStock += qty;
              break;
            case 'return_to_store':
              if (qty > target.inUseStock) throw new Error(`Only ${target.inUseStock} ${target.unit} in rooms/use.`);
              target.inUseStock -= qty;
              target.storeStock += qty;
              break;
            case 'mark_damaged_from_use':
              if (qty > target.inUseStock) throw new Error(`Only ${target.inUseStock} ${target.unit} in rooms/use.`);
              target.inUseStock -= qty;
              target.damagedStock += qty;
              break;
            case 'mark_damaged_from_store':
              if (qty > target.storeStock) throw new Error(`Only ${target.storeStock} ${target.unit} in store.`);
              target.storeStock -= qty;
              target.damagedStock += qty;
              break;
            default:
              throw new Error('Invalid housekeeping adjustment action.');
          }
          target.totalStock = target.storeStock + target.inUseStock + target.damagedStock;
          target.updatedAt = new Date().toISOString();
          return target;
        });
        res.json({ item });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Unable to adjust housekeeping stock.',
        });
      }
    }
  );

  router.post(
    '/staff/housekeeping/write-offs',
    requireStaff([
      'Super Administrator',
      'Administrator',
      'Operations Manager',
      'General Manager',
      'Supervisor',
      'Inventory',
    ]),
    async (req: AuthedRequest, res) => {
      const actor = req.staffUser!;
      const { itemId, sourceBucket, quantity, reason, conditionNote } = req.body ?? {};
      const qty = Math.round(Number(quantity));
      if (!Number.isFinite(qty) || qty <= 0) {
        res.status(400).json({ error: 'Write-off quantity must be a positive whole number.' });
        return;
      }
      if (!['storeStock', 'inUseStock', 'damagedStock'].includes(sourceBucket)) {
        res.status(400).json({ error: 'Select source stock bucket (storeStock, inUseStock, or damagedStock).' });
        return;
      }
      if (!HOUSEKEEPING_WRITE_OFF_REASONS.includes(reason)) {
        res.status(400).json({ error: 'Select a valid write-off reason.' });
        return;
      }

      try {
        const writeOff = await withTransaction((db) => {
          if (!Array.isArray(db.housekeepingInventoryItems)) db.housekeepingInventoryItems = [];
          if (!Array.isArray(db.housekeepingWriteOffs)) db.housekeepingWriteOffs = [];
          if (!db.counters) (db as any).counters = {};
          if (typeof db.counters.hkWriteOff !== 'number') {
            db.counters.hkWriteOff = db.housekeepingWriteOffs.length + 1;
          }

          const item = db.housekeepingInventoryItems.find((i) => i.id === itemId);
          if (!item) throw new Error('Housekeeping item not found.');
          const available = item[sourceBucket as 'storeStock' | 'inUseStock' | 'damagedStock'];
          if (qty > available) {
            throw new Error(
              `Cannot request write-off for ${qty} ${item.unit}. Only ${available} ${item.unit} available in ${sourceBucket}.`
            );
          }

          const seq = db.counters.hkWriteOff++;
          const created: HousekeepingWriteOffRequest = {
            id: `hkwo_${Date.now()}_${seq}`,
            writeOffRef: `HKW-2612-${String(seq).padStart(2, '0')}`,
            branchId: item.branchId || actor.branchId || 'br_vi',
            itemId: item.id,
            itemName: item.name,
            category: item.category,
            sourceBucket,
            quantity: qty,
            unitValueNgn: item.unitValueNgn,
            estimatedLossNgn: qty * item.unitValueNgn,
            reason,
            conditionNote: sanitizePlainText(conditionNote || '', 300),
            requestedByStaffId: actor.id,
            requestedByName: actor.name,
            status: 'Pending',
            createdAt: new Date().toISOString(),
          };
          db.housekeepingWriteOffs.unshift(created);
          recordSecurityAudit(db, {
            actorStaffId: actor.id,
            actorName: actor.name,
            actorRole: actor.role,
            branchId: created.branchId,
            action: 'Housekeeping Write-Off Submitted',
            resourceType: 'HousekeepingWriteOffRequest',
            resourceId: created.writeOffRef,
            summary: `${actor.name} requested write-off of ${qty} × ${item.name} (₦${created.estimatedLossNgn.toLocaleString('en-NG')}) — awaiting Auditor / Operations Manager / GM approval.`,
            ipAddress: req.ip,
          });
          return created;
        });
        res.status(201).json({ writeOff });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Unable to submit write-off request.',
        });
      }
    }
  );

  // Strictly Auditor, Operations Manager, General Manager (+ Super Administrator) may approve write-offs
  router.post(
    '/staff/housekeeping/write-offs/:id/review',
    requireStaff(['Auditor', 'Operations Manager', 'General Manager', 'Super Administrator']),
    async (req: AuthedRequest, res) => {
      const actor = req.staffUser!;
      const { decision, comment } = req.body ?? {};
      if (decision !== 'Approved' && decision !== 'Rejected') {
        res.status(400).json({ error: 'Decision must be "Approved" or "Rejected".' });
        return;
      }

      try {
        const writeOff = await withTransaction((db) => {
          const target = (db.housekeepingWriteOffs || []).find((w) => w.id === req.params.id);
          if (!target) throw new Error('Housekeeping write-off request not found.');
          if (target.status !== 'Pending') {
            throw new Error(`Write-off ${target.writeOffRef} is already ${target.status}.`);
          }

          const nowIso = new Date().toISOString();
          if (decision === 'Approved') {
            const item = (db.housekeepingInventoryItems || []).find((i) => i.id === target.itemId);
            if (!item) throw new Error('Associated housekeeping inventory item not found.');
            const avail = item[target.sourceBucket];
            if (target.quantity > avail) {
              throw new Error(
                `Cannot approve write-off: only ${avail} ${item.unit} currently remain in ${target.sourceBucket}.`
              );
            }
            item[target.sourceBucket] = avail - target.quantity;
            item.totalStock = item.storeStock + item.inUseStock + item.damagedStock;
            item.writtenOffTotal += target.quantity;
            item.updatedAt = nowIso;
          }

          target.status = decision;
          target.reviewedByStaffId = actor.id;
          target.reviewedByName = actor.name;
          target.reviewedByRole = actor.role;
          target.reviewComment = sanitizePlainText(comment || '', 240);
          target.reviewedAt = nowIso;

          recordSecurityAudit(db, {
            actorStaffId: actor.id,
            actorName: actor.name,
            actorRole: actor.role,
            branchId: target.branchId,
            action: `Housekeeping Write-Off ${decision}`,
            resourceType: 'HousekeepingWriteOffRequest',
            resourceId: target.writeOffRef,
            summary: `${actor.name} (${actor.role}) ${decision.toLowerCase()} write-off ${target.writeOffRef} (${target.quantity} × ${target.itemName}, ₦${target.estimatedLossNgn.toLocaleString('en-NG')}).`,
            ipAddress: req.ip,
          });
          return target;
        });
        res.json({ writeOff });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Unable to review housekeeping write-off.',
        });
      }
    }
  );
}
