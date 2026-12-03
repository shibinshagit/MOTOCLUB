export type FulfillmentType = "pickup" | "ship"

export const DELIVERY_STATUSES = [
  "Pending",
  "Paid",
  "Packed",
  "Sent",
  "Direct",
  "Shipped",
  "Delivered",
  "Returned",
  "Failed",
] as const

export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number]

export type SaleShippingInput = {
  fulfillmentType?: FulfillmentType
  deliveryStatus?: DeliveryStatus | string | null
  shippingDate?: string | null
  courierPartnerId?: number | null
  courierPartnerName?: string | null
  courierServiceId?: number | null
  courierServiceName?: string | null
  packagingTypeId?: number | null
  packagingTypeName?: string | null
  trackingId?: string | null
  shippingAddress?: string | null
  weightKg?: number | null
  lengthCm?: number | null
  widthCm?: number | null
  heightCm?: number | null
  courierPaidExtra?: number | null
  expenseCourier?: number | null
  expensePacking?: number | null
  shippingNotes?: string | null
  
  // Job Card granular fields
  shippingCity?: string | null
  shippingDistrict?: string | null
  shippingState?: string | null
  shippingStreet?: string | null
  shippingLandmark?: string | null
  shippingAddressType?: string | null
  shippingPincode?: string | null
  customerPhoneOverride?: string | null
}

export type SaleShippingRecord = SaleShippingInput & {
  shippedAt?: string | null
  deliveredAt?: string | null
}

export const DEFAULT_SALE_SHIPPING: Required<
  Pick<
    SaleShippingInput,
    | "fulfillmentType"
    | "deliveryStatus"
    | "courierPartnerId"
    | "courierServiceId"
    | "courierServiceName"
    | "packagingTypeId"
    | "packagingTypeName"
    | "trackingId"
    | "shippingAddress"
    | "weightKg"
    | "lengthCm"
    | "widthCm"
    | "heightCm"
    | "courierPaidExtra"
    | "expenseCourier"
    | "expensePacking"
    | "shippingNotes"
    | "shippingCity"
    | "shippingStreet"
    | "shippingLandmark"
    | "shippingAddressType"
    | "shippingPincode"
    | "customerPhoneOverride"
  >
> = {
  fulfillmentType: "pickup",
  deliveryStatus: "Pending",
  courierPartnerId: null,
  courierServiceId: null,
  courierServiceName: "",
  packagingTypeId: null,
  packagingTypeName: "",
  trackingId: "",
  shippingAddress: "",
  weightKg: null,
  lengthCm: null,
  widthCm: null,
  heightCm: null,
  courierPaidExtra: 0,
  expenseCourier: 0,
  expensePacking: 0,
  shippingNotes: "",
  shippingCity: "",
  shippingStreet: "",
  shippingLandmark: "",
  shippingAddressType: "Home",
  shippingPincode: "",
  customerPhoneOverride: "",
}

export function buildTrackingUrl(template?: string | null, trackingId?: string | null) {
  if (!template || !trackingId?.trim()) return null
  if (template.includes("{tracking_id}")) {
    return template.replaceAll("{tracking_id}", encodeURIComponent(trackingId.trim()))
  }
  return template.endsWith("/")
    ? `${template}${encodeURIComponent(trackingId.trim())}`
    : `${template}/${encodeURIComponent(trackingId.trim())}`
}

export function getSaleDeliveryLabel(sale: {
  fulfillment_type?: string | null
  delivery_status?: string | null
  sale_type?: string | null
  tracking_id?: string | null
}) {
  if (!sale) return "Pending"
  return sale.delivery_status || "Pending"
}

export function normalizeSaleShippingInput(input?: SaleShippingInput | null) {
  const isShip = input?.fulfillmentType === "ship" || Number(input?.courierPaidExtra) > 0
  const fulfillmentType: FulfillmentType = isShip ? "ship" : "pickup"

  if (fulfillmentType === "pickup") {
    return {
      fulfillment_type: "pickup" as const,
      delivery_status: input?.deliveryStatus || "Pending",
      courier_partner_id: null,
      courier_service_id: null,
      courier_service_name: null,
      packaging_type_id: null,
      packaging_type_name: null,
      tracking_id: null,
      shipping_address: null,
      weight_kg: null,
      length_cm: null,
      width_cm: null,
      height_cm: null,
      courier_paid_extra: Number(input?.courierPaidExtra) || 0,
      expense_courier: Number(input?.expenseCourier) || 0,
      expense_packing: Number(input?.expensePacking) || 0,
      shipped_at: null,
      delivered_at: null,
      shipping_notes: null,
      shipping_city: null,
      shipping_district: null,
      shipping_state: null,
      shipping_street: null,
      shipping_landmark: null,
      shipping_address_type: null,
      shipping_pincode: null,
      customer_phone_override: null,
    }
  }

  const deliveryStatus = input?.deliveryStatus || "Pending"
  const shippedAt =
    input && "shippedAt" in input && input.shippedAt
      ? input.shippedAt
      : ["Shipped", "In transit", "Delivered"].includes(String(deliveryStatus))
        ? new Date().toISOString()
        : null
  const deliveredAt =
    input && "deliveredAt" in input && input.deliveredAt
      ? input.deliveredAt
      : deliveryStatus === "Delivered"
        ? new Date().toISOString()
        : null

  return {
    fulfillment_type: "ship" as const,
    delivery_status: deliveryStatus,
    courier_partner_id: input?.courierPartnerId || null,
    courier_partner_name: input?.courierPartnerName?.trim() || null,
    courier_service_id: input?.courierServiceId || null,
    courier_service_name: input?.courierServiceName?.trim() || null,
    packaging_type_id: input?.packagingTypeId || null,
    packaging_type_name: input?.packagingTypeName?.trim() || null,
    tracking_id: input?.trackingId?.trim() || null,
    shipping_address: input?.shippingAddress?.trim() || null,
    weight_kg: input?.weightKg ?? null,
    length_cm: input?.lengthCm ?? null,
    width_cm: input?.widthCm ?? null,
    height_cm: input?.heightCm ?? null,
    courier_paid_extra: Number(input?.courierPaidExtra) || 0,
    expense_courier: Number(input?.expenseCourier) || 0,
    expense_packing: Number(input?.expensePacking) || 0,
    shipped_at: shippedAt,
    delivered_at: deliveredAt,
    shipping_notes: input?.shippingNotes?.trim() || null,
    shipping_city: (input as any)?.shippingCity?.trim() || (input as any)?.shipping_city?.trim() || null,
    shipping_district: (input as any)?.shippingDistrict?.trim() || (input as any)?.shipping_district?.trim() || (input as any)?.district?.trim() || null,
    shipping_state: (input as any)?.shippingState?.trim() || (input as any)?.shipping_state?.trim() || (input as any)?.state?.trim() || null,
    shipping_street: (input as any)?.shippingStreet?.trim() || (input as any)?.shipping_street?.trim() || null,
    shipping_landmark: (input as any)?.shippingLandmark?.trim() || (input as any)?.shipping_landmark?.trim() || null,
    shipping_address_type: (input as any)?.shippingAddressType?.trim() || (input as any)?.shipping_address_type?.trim() || null,
    shipping_pincode: (input as any)?.shippingPincode?.trim() || (input as any)?.shipping_pincode?.trim() || null,
    customer_phone_override: input?.customerPhoneOverride?.trim() || null,
  }
}

export function mapSaleShippingFromRecord(record: Record<string, unknown>): SaleShippingRecord {
  const isJobCard = record.sale_type === "job_card" || String(record.tracking_id || "").startsWith("JC-") || String(record.tracking_id || "").startsWith("DOD")
  const typeOfSale = String(record.type_of_sale || "").trim().toLowerCase()
  const isWalkIn = typeOfSale === "walk in"
  const isCourier = typeOfSale === "pre delivery" || typeOfSale === "cash on delivery"
  const hasCourier = Number(record.courier_paid_extra) > 0 || isCourier
  const mappedFulfillment = record.fulfillment_type as FulfillmentType

  let fulfillmentType: FulfillmentType = "pickup"
  if (isWalkIn) {
    fulfillmentType = "pickup"
  } else if (mappedFulfillment === "ship" || hasCourier || (isJobCard && !isWalkIn)) {
    fulfillmentType = "ship"
  } else if (mappedFulfillment === "pickup") {
    fulfillmentType = "pickup"
  }
  return {
    fulfillmentType,
    deliveryStatus: (record.delivery_status as string) || "Pending",
    courierPartnerId: (record.courier_partner_id as number) || null,
    courierPartnerName: (record.courier_partner_name as string) || "",
    courierServiceId: (record.courier_service_id as number) || null,
    courierServiceName: (record.courier_service_name as string) || "",
    packagingTypeId: (record.packaging_type_id as number) || null,
    packagingTypeName: (record.packaging_type_name as string) || "",
    trackingId: (record.tracking_id as string) || "",
    shippingAddress: (record.shipping_address as string) || 
      [record.shipping_street, record.shipping_landmark, record.shipping_city, record.shipping_district, record.shipping_state, record.shipping_pincode]
        .filter(Boolean)
        .join(", ") || "",
    weightKg: record.weight_kg != null ? Number(record.weight_kg) : null,
    lengthCm: record.length_cm != null ? Number(record.length_cm) : null,
    widthCm: record.width_cm != null ? Number(record.width_cm) : null,
    heightCm: record.height_cm != null ? Number(record.height_cm) : null,
    courierPaidExtra: Number(record.courier_paid_extra) || 0,
    expenseCourier: Number(record.expense_courier) || 0,
    expensePacking: Number(record.expense_packing) || 0,
    shippingNotes: (record.shipping_notes as string) || "",
    shippingDate: (record.shipping_date as string) || null,
    shippedAt: (record.shipped_at as string) || null,
    deliveredAt: (record.delivered_at as string) || null,
    shippingCity: (record.shipping_city as string) || (record.city as string) || (record.customer_city as string) || "",
    shippingDistrict: (record.shipping_district as string) || (record.district as string) || (record.customer_district as string) || "",
    shippingState: (record.shipping_state as string) || (record.state as string) || (record.customer_state as string) || "",
    shippingStreet: (record.shipping_street as string) || (record.street as string) || (record.customer_street as string) || "",
    shippingLandmark: (record.shipping_landmark as string) || (record.landmark as string) || (record.customer_landmark as string) || "",
    shippingAddressType: (record.shipping_address_type as string) || "",
    shippingPincode: (record.shipping_pincode as string) || (record.pincode as string) || (record.customer_pincode as string) || "",
    customerPhoneOverride: (record.customer_phone_override as string) || "",
  }
}

export function isPaidSale(sale: any): boolean {
  if (!sale) return false
  if (
    sale.status === "Cancelled" ||
    sale.status === "Returned" ||
    sale.payment_status?.toLowerCase() === "cancelled" ||
    sale.delivery_status === "Returned" ||
    sale.delivery_status?.toLowerCase() === "returned"
  ) {
    return false
  }
  const pStatus = sale.payment_status?.toLowerCase()
  if (pStatus === "pending") {
    return false
  }
  const total = Number(sale.total_amount) || 0
  const received = Number(sale.received_amount) || 0
  return pStatus === "paid" || pStatus === "completed" || (total > 0 && received >= total)
}

export function isPendingSale(sale: any): boolean {
  if (!sale) return false
  const isCancelledOrReturned =
    sale.status === "Cancelled" ||
    sale.status === "Returned" ||
    sale.payment_status?.toLowerCase() === "cancelled" ||
    sale.payment_status?.toLowerCase() === "returned" ||
    sale.delivery_status === "Returned" ||
    sale.delivery_status?.toLowerCase() === "returned" ||
    sale.delivery_status === "Failed" ||
    sale.delivery_status?.toLowerCase() === "failed" ||
    sale.delivery_status === "Delivered" ||
    sale.delivery_status?.toLowerCase() === "delivered" ||
    sale.delivery_status === "pickup" ||
    sale.delivery_status?.toLowerCase() === "pickup" ||
    sale.fulfillment_type === "pickup" ||
    sale.fulfillment_type?.toLowerCase() === "pickup"

  return !isCancelledOrReturned
}

export function isCriticalSale(sale: any): boolean {
  if (!sale) return false

  const isCancelledOrReturned =
    sale.status === "Cancelled" ||
    sale.status === "Returned" ||
    sale.payment_status?.toLowerCase() === "cancelled" ||
    sale.delivery_status === "Returned" ||
    sale.delivery_status?.toLowerCase() === "returned" ||
    sale.delivery_status === "Failed" ||
    sale.delivery_status?.toLowerCase() === "failed"

  if (isCancelledOrReturned) return false

  const pStatus = (sale.payment_status || "").trim().toLowerCase()
  if (pStatus === "pending") return false

  const isPaid = isPaidSale(sale)
  const isPartialOrCredit =
    pStatus === "partial" ||
    pStatus === "credit" ||
    pStatus === "cod" ||
    sale.status?.toLowerCase() === "credit" ||
    sale.status?.toLowerCase() === "partial"

  if (!isPaid && !isPartialOrCredit) return false

  const dStatus = (sale.delivery_status || "Pending").trim().toLowerCase()
  const allowedCriticalStatuses = ["pending", "paid", "packed", "sent", "direct"]

  return allowedCriticalStatuses.includes(dStatus)
}

export function isJobCardSale(sale: any): boolean {
  if (!sale) return false
  return (
    sale.sale_type === "job_card" ||
    String(sale.tracking_id || "").startsWith("JC-") ||
    String(sale.tracking_id || "").startsWith("DOD")
  )
}

export function isNormalSale(sale: any): boolean {
  if (!sale) return false
  return !isJobCardSale(sale)
}


