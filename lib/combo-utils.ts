export type ComboStatus = "active" | "inactive" | "scheduled" | "expired"
export type ComboApprovalStatus = "draft" | "pending" | "approved" | "rejected"

export interface ComboVariantInfo {
  id: number
  variant_name: string
  sku?: string | null
  price: number
  mrp: number
  msp: number
}

export interface ComboProductOption {
  id: number
  name: string
  sku?: string | null
  price: number
  mrp: number
  msp: number
  variants: ComboVariantInfo[]
}

export interface ProductComboItem {
  id?: number
  combo_id?: number
  product_id: number
  variant_id?: number | null
  quantity: number
  discount_percentage: number
  original_price: number
  offer_price: number
  product_name?: string
  variant_name?: string | null
  variants?: ComboVariantInfo[]
}

export interface ProductCombo {
  id: number
  name: string
  description?: string | null
  image_url?: string | null
  original_total: number
  calculated_total: number
  combo_price: number
  is_active: boolean
  start_date?: string | null
  end_date?: string | null
  approval_status?: ComboApprovalStatus
  reviewed_by?: number | null
  reviewed_at?: string | null
  rejection_reason?: string | null
  created_by?: number | null
  created_at?: string
  updated_at?: string
  items: ProductComboItem[]
}

export interface ComboFormItemInput {
  product_id: number
  variant_id?: number | null
  quantity: number
  discount_percentage: number
  original_price: number
}

export interface ComboFormInput {
  name: string
  description?: string | null
  image_url?: string | null
  is_active: boolean
  start_date?: string | null
  end_date?: string | null
  items: ComboFormItemInput[]
}

export function calculateOfferPrice(originalPrice: number, discountPercentage: number): number {
  const clampedDiscount = Math.min(100, Math.max(0, Number(discountPercentage) || 0))
  const price = Number(originalPrice) || 0
  return Number((price * (1 - clampedDiscount / 100)).toFixed(2))
}

export function calculateComboTotals(
  items: Array<{ original_price: number; discount_percentage: number; quantity: number }>
) {
  let originalTotal = 0
  let calculatedTotal = 0

  for (const item of items) {
    const qty = Math.max(1, Number(item.quantity) || 1)
    const orig = Number(item.original_price) || 0
    const offer = calculateOfferPrice(orig, item.discount_percentage)
    originalTotal += orig * qty
    calculatedTotal += offer * qty
  }

  originalTotal = Number(originalTotal.toFixed(2))
  calculatedTotal = Number(calculatedTotal.toFixed(2))
  const comboPrice = Math.round(calculatedTotal)
  const totalSavings = Number(Math.max(0, originalTotal - comboPrice).toFixed(2))
  const overallDiscountPercent =
    originalTotal > 0 ? Number(((totalSavings / originalTotal) * 100).toFixed(1)) : 0

  return {
    originalTotal,
    calculatedTotal,
    comboPrice,
    totalSavings,
    overallDiscountPercent,
  }
}

export function getComboStatus(combo: {
  is_active: boolean
  start_date?: string | null
  end_date?: string | null
}): ComboStatus {
  if (!combo.is_active) return "inactive"

  const today = new Date().toISOString().slice(0, 10)
  const start = combo.start_date ? String(combo.start_date).slice(0, 10) : null
  const end = combo.end_date ? String(combo.end_date).slice(0, 10) : null

  if (start && today < start) return "scheduled"
  if (end && today > end) return "expired"
  return "active"
}

export function isComboLive(combo: {
  is_active: boolean
  start_date?: string | null
  end_date?: string | null
  approval_status?: ComboApprovalStatus
}): boolean {
  return combo.approval_status === "approved" && getComboStatus(combo) === "active"
}
