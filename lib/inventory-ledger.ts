import "server-only"

/**
 * The only mutable inventory balance is product_batch_device_stock.stock.
 * Product, variant, and product_batches.remaining_quantity are projections
 * of that ledger. Callers must invoke this inside their database transaction.
 */
export async function applyBatchLedgerMovement(
  query: any,
  input: {
    batchId: number
    deviceId: number
    quantity: number
    productId: number
    variantId: number | null
    type: string
    referenceId?: number | null
    referenceType?: string | null
    notes?: string
    createdBy: number
  },
) {
  if (!Number.isFinite(input.quantity) || input.quantity === 0) {
    throw new Error("Inventory movement quantity must be non-zero")
  }

  const batches = await query`
    SELECT id, product_id, product_variant_id
    FROM product_batches
    WHERE id = ${input.batchId}
    FOR UPDATE
  `
  const batch = batches[0]
  if (!batch || Number(batch.product_id) !== input.productId ||
    (input.variantId != null && Number(batch.product_variant_id) !== Number(input.variantId))) {
    throw new Error("Batch does not belong to the selected product variant")
  }

  if (input.quantity < 0) {
    const rows = await query`
      UPDATE product_batch_device_stock
      SET stock = stock + ${input.quantity}, updated_at = NOW()
      WHERE batch_id = ${input.batchId}
        AND device_id = ${input.deviceId}
        AND stock + ${input.quantity} >= 0
      RETURNING stock
    `
    if (!rows.length) throw new Error("Insufficient stock in the selected batch")
  } else {
    await query`
      INSERT INTO product_batch_device_stock (batch_id, device_id, stock, updated_at)
      VALUES (${input.batchId}, ${input.deviceId}, ${input.quantity}, NOW())
      ON CONFLICT (batch_id, device_id)
      DO UPDATE SET stock = product_batch_device_stock.stock + EXCLUDED.stock, updated_at = NOW()
    `
  }

  await query`
    INSERT INTO product_stock_history (
      product_id, product_variant_id, batch_id, quantity, type,
      reference_id, reference_type, notes, created_by, device_id
    ) VALUES (
      ${input.productId}, ${input.variantId}, ${input.batchId}, ${input.quantity}, ${input.type},
      ${input.referenceId || null}, ${input.referenceType || null}, ${input.notes || ""},
      ${input.createdBy}, ${input.deviceId}
    )
  `
}

/**
 * Syncs product_variants (cost_price, wholesale_price) and products (wholesale_price)
 * to the oldest active FIFO batch that still has positive stock.
 * Falls back to the most recent batch's cost_price if all batches are <= 0.
 */
export async function syncActiveBatchCost(
  query: any,
  productId: number,
  variantId: number | null,
) {
  const activeBatches = variantId != null
    ? await query`
        SELECT pb.cost_price
        FROM product_batches pb
        WHERE pb.product_id = ${productId}
          AND pb.product_variant_id = ${variantId}
          AND pb.status = 'active'
          AND COALESCE((
            SELECT SUM(pbds.stock)
            FROM product_batch_device_stock pbds
            WHERE pbds.batch_id = pb.id
          ), 0) > 0
        ORDER BY pb.created_at ASC, pb.id ASC
        LIMIT 1
      `
    : await query`
        SELECT pb.cost_price
        FROM product_batches pb
        WHERE pb.product_id = ${productId}
          AND pb.status = 'active'
          AND COALESCE((
            SELECT SUM(pbds.stock)
            FROM product_batch_device_stock pbds
            WHERE pbds.batch_id = pb.id
          ), 0) > 0
        ORDER BY pb.created_at ASC, pb.id ASC
        LIMIT 1
      `

  let targetCost = activeBatches[0]?.cost_price

  if (targetCost == null) {
    const latestBatches = variantId != null
      ? await query`
          SELECT cost_price
          FROM product_batches
          WHERE product_id = ${productId}
            AND product_variant_id = ${variantId}
            AND status != 'inactive'
          ORDER BY created_at DESC, id DESC
          LIMIT 1
        `
      : await query`
          SELECT cost_price
          FROM product_batches
          WHERE product_id = ${productId}
            AND status != 'inactive'
          ORDER BY created_at DESC, id DESC
          LIMIT 1
        `
    targetCost = latestBatches[0]?.cost_price
  }

  if (targetCost == null) return

  const numericCost = Number(targetCost)
  if (!Number.isFinite(numericCost) || numericCost <= 0) return

  if (variantId != null) {
    await query`
      UPDATE product_variants
      SET cost_price = ${numericCost},
          wholesale_price = ${numericCost}
      WHERE id = ${variantId}
    `
  }

  await query`
    UPDATE products
    SET wholesale_price = ${numericCost},
        updated_at = NOW()
    WHERE id = ${productId}
  `
}
