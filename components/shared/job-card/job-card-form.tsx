"use client"

import { useState, useEffect } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { Plus, Trash2, CheckCircle2, User, Phone, MapPin, Loader2, AlertCircle, Layers } from "lucide-react"
import SelectComboModal, { SelectedComboOrderItem } from "@/components/shared/select-combo-modal"
import { ProductCombo, getMinimumRequiredComboItems } from "@/lib/combo-utils"
import { useToast } from "@/components/ui/use-toast"
import { useSelector } from "react-redux"
import { selectDeviceId, selectDeviceCurrency } from "@/store/slices/deviceSlice"
import { selectActiveStaff } from "@/store/slices/staffSlice"
import { createJobCard, updateJobCard } from "@/app/actions/job-card-actions"
import { getSaleDetails } from "@/app/actions/sale-actions"
import { getCustomerAddresses, addSecondaryCustomerAddress, setDefaultCustomerAddress } from "@/app/actions/customer-actions"
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog"

import CustomerSelectSimple from "@/components/sales/customer-select-simple"
import { getProducts } from "@/app/actions/product-actions"
import ProductSelectSimple from "@/components/sales/product-select-simple"
import NewProductModal from "@/components/sales/new-product-modal"
import { formatPhoneNumber } from "@/lib/utils"
import { VariantSelect } from "./variant-select"
import { JobCardSuccess } from "./job-card-success"
import { JobCardWhatsappConfirmation } from "./job-card-whatsapp-confirmation"
import { useFormDraft } from "@/hooks/use-form-draft"
import { DraftIndicator } from "@/components/shared/draft-indicator"
import { useConfirm } from "@/hooks/use-confirm"
import { useCallback, useMemo, useRef } from "react"
import { smartCapChange } from "@/lib/text-format"
import { SplitPaymentInput, isCodMethod } from "@/components/shared/split-payment-input"
import { PaymentRecordInput } from "@/types/payment"

interface ProductRow {
  id: string
  productId: number | null
  productName: string
  productObj: any // To hold the full product object for variants
  variantId: number | null
  batchId?: number | null // kept from an existing line so an edit does not move stock between batches
  variantName: string
  quantity: number
  price: number // Selling price (editable, MRP)
  msp: number // Minimum Selling Price (read-only)
  costPrice: number // Cost price (read-only from inventory)
}

export function JobCardForm({
  onClose,
  editSaleId,
  initialCustomer,
  crmLeadId,
  initialProducts,
  initialNotes,
  canCreateProducts = true,
  onSuccess,
}: {
  onClose?: () => void
  editSaleId?: number | null
  initialCustomer?: any
  crmLeadId?: number
  initialProducts?: any[]
  initialNotes?: string
  /** Staff can only pick existing products; admins keep "Add New Product". */
  canCreateProducts?: boolean
  onSuccess?: (data?: any) => void
}) {
  const deviceId = useSelector(selectDeviceId)
  const currency = useSelector(selectDeviceCurrency)
  const activeStaff = useSelector(selectActiveStaff)
  const { toast } = useToast()

  const [isLoading, setIsLoading] = useState(false)
  const [isSuccess, setIsSuccess] = useState(false)
  const [isNewProductModalOpen, setIsNewProductModalOpen] = useState(false)
  const [activeRowIdForNewProduct, setActiveRowIdForNewProduct] = useState<string | null>(null)

  const handleProductCreated = (newProduct: any) => {
    if (newProduct && activeRowIdForNewProduct) {
      const price = newProduct.mrp || newProduct.price || newProduct.msp || 0
      const wsPrice = newProduct.wholesale_price || newProduct.cost_price || 0
      const stock = newProduct.stock ?? 0
      handleProductSelect(
        activeRowIdForNewProduct,
        newProduct.id,
        newProduct.name,
        price,
        wsPrice,
        stock,
        newProduct
      )
    }
    setIsNewProductModalOpen(false)
    setActiveRowIdForNewProduct(null)
  }

  const [successData, setSuccessData] = useState<any>(null)

  // Form State
  const [customerId, setCustomerId] = useState<number | null>(null)
  const [customerName, setCustomerName] = useState("")
  const [customerPhone, setCustomerPhone] = useState("")
  const [typeOfSale, setTypeOfSale] = useState<string>("")
  const [originalDeliveryStatus, setOriginalDeliveryStatus] = useState("")
  const [paymentStatus, setPaymentStatus] = useState<string>("Pending")

  // Shipping Address Fields
  const [shippingCity, setShippingCity] = useState("")
  const [shippingDistrict, setShippingDistrict] = useState("")
  const [shippingState, setShippingState] = useState("")
  const [shippingStreet, setShippingStreet] = useState("")
  const [shippingArea, setShippingArea] = useState("")
  const [shippingLandmark, setShippingLandmark] = useState("")
  const [shippingAddressType, setShippingAddressType] = useState("Home")
  const [shippingPincode, setShippingPincode] = useState("")
  const [shippingPhone, setShippingPhone] = useState("")
  const [shippingNotes, setShippingNotes] = useState("")
  const [customerAddresses, setCustomerAddresses] = useState<any[]>([])

  const [isAddAddressModalOpen, setIsAddAddressModalOpen] = useState(false)
  const [isSubmittingAddress, setIsSubmittingAddress] = useState(false)
  const [newAddress, setNewAddress] = useState({
    phone: "",
    city: "",
    district: "",
    state: "",
    pincode: "",
    street: "",
    area: "",
    landmark: "",
    address_type: "Home",
    is_default: false
  })

  const [courierPaidExtra, setCourierPaidExtra] = useState<number | "">(0)
  const [paymentMethod, setPaymentMethod] = useState<string>("UPI")
  const [payments, setPayments] = useState<PaymentRecordInput[]>([
    { paymentMethod: "UPI", amount: 0 },
  ])
  const [isPaymentValid, setIsPaymentValid] = useState<boolean>(true)
  const [receivedAmount, setReceivedAmount] = useState<number>(0)
  const [balanceAmount, setBalanceAmount] = useState<number>(0)

  // Clear legacy localStorage key so it never restores a stuck 100
  useEffect(() => {
    try {
      localStorage.removeItem("defaultCourierPaidExtra")
    } catch {
      // ignore
    }
  }, [])

  const [products, setProducts] = useState<ProductRow[]>([
    {
      id: crypto.randomUUID(),
      productId: null,
      productName: "",
      productObj: null,
      variantId: null,
      variantName: "",
      quantity: 1,
      price: 0,
      msp: 0,
      costPrice: 0,
    }
  ])

  const { confirm, ConfirmDialog } = useConfirm()

  const draftData = useMemo(() => ({
    customerId,
    customerName,
    customerPhone,
    typeOfSale,
    shippingCity,
    shippingDistrict,
    shippingState,
    shippingStreet,
    shippingArea,
    shippingLandmark,
    shippingAddressType,
    shippingPincode,
    shippingPhone,
    shippingNotes,
    courierPaidExtra,
    paymentStatus,
    paymentMethod,
    payments,
    products,
  }), [
    customerId,
    customerName,
    customerPhone,
    typeOfSale,
    shippingCity,
    shippingDistrict,
    shippingState,
    shippingStreet,
    shippingArea,
    shippingLandmark,
    shippingAddressType,
    shippingPincode,
    shippingPhone,
    shippingNotes,
    courierPaidExtra,
    paymentStatus,
    paymentMethod,
    payments,
    products,
  ])

  const hasMeaningfulJobCardData = useCallback((d: typeof draftData) => {
    if (!d) return false
    if (d.customerId !== null) return true
    if (d.customerName && d.customerName.trim() !== "") return true
    if (d.customerPhone && d.customerPhone.trim() !== "") return true
    if (d.typeOfSale && d.typeOfSale.trim() !== "") return true
    if (d.shippingCity && d.shippingCity.trim() !== "") return true
    if (d.shippingStreet && d.shippingStreet.trim() !== "") return true
    if (d.shippingPincode && d.shippingPincode.trim() !== "") return true
    if (d.shippingNotes && d.shippingNotes.trim() !== "") return true
    if (Array.isArray(d.products)) {
      const hasProduct = d.products.some(
        (p) => p.productId !== null || (p.productName && p.productName.trim() !== "")
      )
      if (hasProduct) return true
    }
    return false
  }, [])

  const {
    getDraft,
    clearDraft,
    hasDraft,
    status: draftStatus,
    lastSaved,
    markHydrated,
  } = useFormDraft({
    formId: "job-card",
    userId: deviceId,
    data: draftData,
    enabled: !editSaleId && !isSuccess,
    hasMeaningfulData: hasMeaningfulJobCardData,
  })

  const hasInitializedDraftRef = useRef(false)

  useEffect(() => {
    if (hasInitializedDraftRef.current) return
    hasInitializedDraftRef.current = true

    if (editSaleId) {
      loadExistingData(editSaleId)
      return
    }

    const draft = getDraft()
    if (draft && hasMeaningfulJobCardData(draft)) {
      setCustomerId(draft.customerId ?? null)
      setCustomerName(draft.customerName || "")
      setCustomerPhone(draft.customerPhone || "")
      if (draft.typeOfSale) {
        setTypeOfSale(draft.typeOfSale)
      }
      setShippingCity(draft.shippingCity || "")
      setShippingDistrict(draft.shippingDistrict || "")
      setShippingState(draft.shippingState || "")
      setShippingStreet(draft.shippingStreet || "")
      setShippingArea(draft.shippingArea || "")
      setShippingLandmark(draft.shippingLandmark || "")
      setShippingAddressType(draft.shippingAddressType || "Home")
      setShippingPincode(draft.shippingPincode || "")
      setShippingPhone(draft.shippingPhone || "")
      setShippingNotes(draft.shippingNotes || "")
      if (draft.courierPaidExtra !== undefined && draft.courierPaidExtra !== null) {
        setCourierPaidExtra(draft.courierPaidExtra)
      }
      if (draft.paymentStatus) {
        setPaymentStatus(draft.paymentStatus)
      }
      if (draft.paymentMethod) {
        setPaymentMethod(draft.paymentMethod)
      }
      if (Array.isArray(draft.payments) && draft.payments.length > 0) {
        setPayments(draft.payments)
      }
      if (Array.isArray(draft.products) && draft.products.length > 0) {
        setProducts(draft.products)
      }
      if (draft.customerId) {
        getCustomerAddresses(draft.customerId).then((res) => {
          if (res.success && res.data && res.data.length > 0) {
            setCustomerAddresses(res.data)
          }
        })
      }
      markHydrated()
    } else if (initialCustomer) {
      setCustomerId(initialCustomer.id || null)
      setCustomerName(initialCustomer.name || "")
      const formattedPhone = formatPhoneNumber(initialCustomer.phone || "")
      setCustomerPhone(formattedPhone)
      setShippingPhone(formattedPhone)
      if (initialCustomer.id) {
        getCustomerAddresses(initialCustomer.id).then((res) => {
          if (res.success && res.data && res.data.length > 0) {
            setCustomerAddresses(res.data)
            const defaultAddr = res.data.find((a: any) => a.is_default) || res.data[0]
            setShippingCity(defaultAddr.city || "")
            setShippingDistrict(defaultAddr.district || "")
            setShippingState(defaultAddr.state || "")
            setShippingStreet(defaultAddr.street || "")
            setShippingArea(defaultAddr.area || "")
            setShippingLandmark(defaultAddr.landmark || "")
            setShippingAddressType(defaultAddr.address_type || "Home")
            setShippingPincode(defaultAddr.pincode || "")
            setShippingPhone(formatPhoneNumber(defaultAddr.phone || initialCustomer.phone || ""))
          }
        })
      }
      // CRM lead interest: preselect only. The salesperson can still edit or remove these rows.
      if (crmLeadId && initialProducts && initialProducts.length > 0) {
        const seeded: ProductRow[] = initialProducts.map((lp: any) => ({
          id: crypto.randomUUID(),
          productId: lp.product_id,
          productName: lp.product_name || "",
          productObj: null,
          variantId: lp.variant_id || null,
          variantName: lp.variant_name || "",
          quantity: 1,
          price: Number(lp.price) || 0,
          msp: 0,
          costPrice: 0,
        }))
        setProducts(seeded)
        // Load full product details (variants, msp, cost) the same way the product picker does
        seeded.forEach(async (row) => {
          try {
            const res = await getProducts(deviceId || 1, 1, String(row.productId))
            const full = res.success ? res.data?.find((x: any) => Number(x.id) === row.productId) : null
            if (!full) return
            const variant = row.variantId ? full.variants?.find((v: any) => v.id === row.variantId) : null
            setProducts((prev) => prev.map((p) => p.id === row.id ? {
              ...p,
              productObj: full,
              msp: Number(variant?.msp ?? full.msp ?? 0),
              costPrice: Number(variant?.cost_price ?? full.cost_price ?? full.variants?.[0]?.cost_price ?? 0),
            } : p))
          } catch (err) {
            console.error("Failed to load CRM interest product:", err)
          }
        })
      }
      if (initialNotes) {
        setShippingNotes(initialNotes)
      }
      markHydrated()
    } else {
      markHydrated()
    }
  }, [editSaleId, initialCustomer, initialNotes, getDraft, hasMeaningfulJobCardData, markHydrated])

  const loadExistingData = async (id: number) => {
    setIsLoading(true)
    const res = await getSaleDetails(id)
    if (res.success && res.data) {
      const sale = res.data.sale
      const items = res.data.items
      setCustomerId(sale.customer_id)
      setCustomerName(sale.customer_name_override || sale.customer_name || "")
      setCustomerPhone(formatPhoneNumber(sale.customer_phone_override || sale.customer_phone || ""))
      setTypeOfSale(sale.type_of_sale || "")
      setShippingCity(sale.shipping_city || "")
      setShippingDistrict(sale.shipping_district || "")
      setShippingState(sale.shipping_state || "")
      setShippingStreet(sale.shipping_street || "")
      setShippingArea(sale.shipping_area || "")
      setShippingLandmark(sale.shipping_landmark || "")
      setShippingAddressType(sale.shipping_address_type || "Home")
      setShippingPincode(sale.shipping_pincode || "")
      setShippingPhone(formatPhoneNumber(sale.customer_phone_override || sale.customer_phone || ""))
      setShippingNotes(sale.shipping_notes || "")
      setCourierPaidExtra(Number(sale.courier_paid_extra) || 0)
      setOriginalDeliveryStatus(sale.delivery_status || "Pending")
      setPaymentStatus(sale.payment_status || "Pending")
      setPaymentMethod(sale.payment_method || "UPI")

      const loadedPayments =
        Array.isArray(sale.payments) && sale.payments.length > 0
          ? sale.payments
          : Array.isArray(res.data?.payments) && res.data.payments.length > 0
            ? res.data.payments
            : null

      if (loadedPayments && loadedPayments.length > 0) {
        const mapped = loadedPayments.map((p: any) => ({
          id: p.id,
          paymentMethod: p.paymentMethod || p.payment_method || "UPI",
          amount: Number(p.amount) || 0,
          referenceNumber: p.referenceNumber || p.reference_number || undefined,
          notes: p.notes || undefined,
        }))
        setPayments(mapped)
        const totalPaid = mapped.reduce((sum: number, p: any) => sum + (Number(p.amount) || 0), 0)
        setReceivedAmount(totalPaid)
        setBalanceAmount(Math.max(0, (Number(sale.total_amount) || 0) - totalPaid))
      } else {
        const amt =
          sale.payment_status === "Paid"
            ? Number(sale.total_amount) || 0
            : Number(sale.received_amount) || 0
        setPayments([
          {
            paymentMethod: sale.payment_method || "UPI",
            amount: amt,
          },
        ])
        setReceivedAmount(amt)
        setBalanceAmount(Math.max(0, (Number(sale.total_amount) || 0) - amt))
      }
      if (sale.customer_id) {
        getCustomerAddresses(sale.customer_id).then((addrRes) => {
          if (addrRes.success && addrRes.data && addrRes.data.length > 0) {
            setCustomerAddresses(addrRes.data)
          }
        })
      }

      if (items && items.length > 0) {
        setProducts(items.map((item: any) => ({
          id: crypto.randomUUID(),
          productId: item.product_id,
          productName: item.service_name || item.product_name || "",
          productObj: null,
          variantId: item.product_variant_id,
          batchId: item.batch_id || null,
          variantName: item.variant_name || "",
          quantity: item.quantity,
          price: item.price || item.wholesale_price,
          msp: item.msp || 0,
          costPrice: item.cost || item.wholesale_price || 0,
        })))
      }
    } else {
      toast({ title: "Error", description: "Failed to load Job Card data", variant: "destructive" })
    }
    setIsLoading(false)
  }

  const addProductRow = () => {
    setProducts([
      ...products,
      {
        id: crypto.randomUUID(),
        productId: null,
        productName: "",
        productObj: null,
        variantId: null,
        variantName: "",
        quantity: 1,
        price: 0,
        msp: 0,
        costPrice: 0,
      }
    ])
  }

  const [isComboModalOpen, setIsComboModalOpen] = useState(false)

  const handleAddComboItems = (combo: ProductCombo, items: SelectedComboOrderItem[]) => {
    const newRows = items.map((item) => ({
      id: crypto.randomUUID(),
      productId: item.product_id,
      productName: item.product_name,
      productObj: null,
      variantId: item.variant_id ?? null,
      variantName: item.variant_name || "",
      quantity: item.quantity,
      price: item.applied_unit_price,
      msp: item.applied_unit_price,
      costPrice: item.cost_price || 0,
      comboId: combo.id,
      comboName: combo.name,
      comboOriginalPrice: item.original_price,
      comboOfferPrice: item.offer_price,
      comboTotalItems: combo.items.length,
    }))

    setProducts((prev: any[]) => {
      const nonEmpty = prev.filter((p) => p.productId !== null)
      return [...nonEmpty, ...newRows]
    })
  }

  const removeProductRow = (id: string) => {
    const removed = products.find((p: any) => p.id === id) as any
    const remaining = products.filter((p: any) => p.id !== id)

    if (remaining.length === 0) {
      setProducts([{
        id: crypto.randomUUID(),
        productId: null,
        productName: "",
        productObj: null,
        variantId: null,
        variantName: "",
        quantity: 1,
        price: 0,
        msp: 0,
        costPrice: 0,
      }])
      return
    }

    if (removed?.comboId) {
      const comboId = removed.comboId
      const comboRemaining = remaining.filter((p: any) => p.comboId === comboId)
      const totalItems = removed.comboTotalItems || comboRemaining.length + 1
      const minRequired = getMinimumRequiredComboItems(totalItems)
      if (comboRemaining.length > 0 && comboRemaining.length < minRequired) {
        setProducts(
          remaining.map((p: any) =>
            p.comboId === comboId && p.comboOriginalPrice !== undefined
              ? { ...p, price: p.comboOriginalPrice }
              : p
          )
        )
        toast({
          title: "Combo offer removed",
          description: `Fewer than ${minRequired} items remain for "${removed.comboName}". Remaining items reverted to regular price.`,
        })
        return
      }
    }

    setProducts(remaining)
  }

  const updateProductRow = (id: string, field: keyof ProductRow, value: any) => {
    setProducts(prev => prev.map((p) => p.id === id ? { ...p, [field]: value } : p))
  }

  const handleProductSelect = (
    rowId: string, 
    productId: number, 
    productName: string, 
    price: number, 
    wholesalePrice?: number, 
    stock?: number, 
    productObj?: any
  ) => {
    const defaultCostPrice = productObj?.cost_price || productObj?.variants?.[0]?.cost_price || 0
    const defaultMrp = productObj?.mrp || productObj?.price || price
    const defaultMsp = productObj?.msp || productObj?.variants?.[0]?.msp || 0
    const initialPrice = productObj?.variant_id ? (productObj?.mrp || productObj?.price || price) : defaultMrp
    const initialMsp = productObj?.variant_id ? (productObj?.msp || defaultMsp) : defaultMsp
    
    setProducts(prev => prev.map((p) => {
      if (p.id === rowId) {
        // If we're hydrating an existing row (product ID matches and we already have a name),
        // we just want to inject the full product object without overwriting saved prices/variants.
        if (p.productId === productId && p.productName) {
          return {
            ...p,
            productObj: productObj || p.productObj
          }
        }
        
        return {
          ...p,
          productId,
          productName,
          productObj: productObj || p.productObj,
          price: initialPrice, // Initialize with MRP or price
          msp: initialMsp,
          costPrice: defaultCostPrice,
          variantId: productObj?.variant_id || null, // Reset variant when product changes
          batchId: null,
          variantName: "",
        }
      }
      return p
    }))
  }

  const handleSaveNewAddress = async () => {
    if (!customerId) return
    setIsSubmittingAddress(true)
    
    const res = await addSecondaryCustomerAddress(customerId, newAddress)
    if (res.success && res.data) {
      toast({ title: "Success", description: "Address added successfully." })
      
      // Refresh addresses
      const addrRes = await getCustomerAddresses(customerId)
      if (addrRes.success) {
        setCustomerAddresses(addrRes.data)
      }
      
      // Select the newly added address
      const added = res.data
      setShippingCity(added.city || "")
      setShippingDistrict(added.district || "")
      setShippingState(added.state || "")
      setShippingStreet(added.street || "")
      setShippingArea(added.area || "")
      setShippingLandmark(added.landmark || "")
      setShippingAddressType(added.address_type || "Home")
      setShippingPincode(added.pincode || "")
      setShippingPhone(formatPhoneNumber(added.phone || customerPhone || ""))
      
      setIsAddAddressModalOpen(false)
      setNewAddress({ phone: "", city: "", district: "", state: "", pincode: "", street: "", area: "", landmark: "", address_type: "Home", is_default: false })
    } else {
      toast({ title: "Error", description: res.message || "Failed to add address.", variant: "destructive" })
    }
    setIsSubmittingAddress(false)
  }

  const handleSetDefaultAddress = async (addressId: number) => {
    if (!customerId) return
    const res = await setDefaultCustomerAddress(customerId, addressId)
    if (res.success) {
      toast({ title: "Success", description: "Default address updated." })
      const addrRes = await getCustomerAddresses(customerId)
      if (addrRes.success) {
        setCustomerAddresses(addrRes.data)
      }
    } else {
      toast({ title: "Error", description: res.message || "Failed to update default address.", variant: "destructive" })
    }
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()

    if (!typeOfSale || !typeOfSale.trim()) {
      toast({ title: "Validation Error", description: "Please select Type of customer", variant: "destructive" })
      return
    }

    if (!customerName.trim()) {
      toast({ title: "Validation Error", description: "Customer Name is required", variant: "destructive" })
      return
    }

    if (!shippingPhone.trim() && !customerPhone.trim()) {
      toast({ title: "Validation Error", description: "Contact Number / Phone is required", variant: "destructive" })
      return
    }

    if (!shippingPincode.trim()) {
      toast({ title: "Validation Error", description: "Pincode is required", variant: "destructive" })
      return
    }

    const validProducts = products.filter(p => p.productId !== null)
    if (validProducts.length === 0) {
      toast({ title: "Validation Error", description: "Add at least one product", variant: "destructive" })
      return
    }

    // Check if variant is selected for products that have variants
    for (const p of validProducts) {
      if (p.productObj?.has_variants && !p.variantId) {
        toast({ title: "Validation Error", description: `Please select a variant for ${p.productName}`, variant: "destructive" })
        return
      }
    }

    if (!isPaymentValid) {
      toast({ title: "Validation Error", description: "Please resolve payment amount errors before submitting", variant: "destructive" })
      return
    }

    setIsLoading(true)

    try {
      const input = {
        customerName,
        customerPhone,
        customerId,
        typeOfSale,
        fulfillmentType: ["pre delivery", "cash on delivery"].includes((typeOfSale || "").toLowerCase().trim()) ? ("ship" as const) : ("pickup" as const),
        paymentStatus: paymentStatus || "Pending",
        paymentMethod: paymentMethod || payments[0]?.paymentMethod || "UPI",
        payments: payments.map(p => ({
          id: p.id,
          paymentMethod: p.paymentMethod || "UPI",
          amount: Number(p.amount) || 0,
          referenceNumber: p.referenceNumber?.trim() || undefined,
          notes: p.notes?.trim() || undefined,
        })),
        receivedAmount,
        balanceAmount,
        deviceId,
        staffId: activeStaff?.id || null,
        crmLeadId,
        shippingPhone,
        shippingCity,
        shippingDistrict,
        shippingState,
        shippingStreet,
        shippingArea,
        shippingLandmark,
        shippingAddressType,
        shippingPincode,
        shippingNotes,
        courierPaidExtra: Number(courierPaidExtra) || 0,
        products: validProducts.map(p => ({
          productId: p.productId!,
          productName: p.productName,
          variantId: p.variantId || undefined,
          batchId: p.batchId || undefined,
          quantity: p.quantity,
          price: p.price,
          costPrice: p.costPrice || 0,
        }))
      }

      let res;
      if (editSaleId) {
        res = await updateJobCard(editSaleId, input)
      } else {
        res = await createJobCard(input)
      }

      if (res.success && res.data) {
        if (!editSaleId) {
          clearDraft()
        }
        onSuccess?.(res.data)
        if (editSaleId && originalDeliveryStatus?.toLowerCase() === "pending") {
          setSuccessData({ ...res.data, showWhatsappConfirmation: true, saleData: input })
          setIsSuccess(true)
        } else if (editSaleId && onClose) {
          // After an update, go straight back to the sales list (the owner of this modal reloads it on close)
          onClose()
        } else {
          setSuccessData(res.data)
          setIsSuccess(true)
        }
        toast({ title: "Success", description: editSaleId ? "Job Card updated successfully" : "Job Card created successfully" })
      } else {
        toast({ title: "Error", description: res.message || "Failed to save Job Card", variant: "destructive" })
      }
    } catch (err: any) {
      toast({ title: "Error", description: err.message || "An unexpected error occurred", variant: "destructive" })
    } finally {
      setIsLoading(false)
    }
  }

  const resetForm = () => {
    if (!editSaleId) {
      clearDraft()
    }
    setCustomerId(null)
    setCustomerName("")
    setCustomerPhone("")
    setTypeOfSale("")
    setShippingCity("")
    setShippingDistrict("")
    setShippingState("")
    setShippingStreet("")
    setShippingArea("")
    setShippingLandmark("")
    setShippingAddressType("Home")
    setShippingPincode("")
    setShippingPhone("")
    setShippingNotes("")
    setCustomerAddresses([])
    setCourierPaidExtra(0)
    setPaymentStatus("Pending")
    setPaymentMethod("UPI")
    setPayments([{ paymentMethod: "UPI", amount: 0 }])
    setIsPaymentValid(true)
    setReceivedAmount(0)
    setBalanceAmount(0)
    setProducts([{
      id: crypto.randomUUID(),
      productId: null,
      productName: "",
      productObj: null,
      variantId: null,
      variantName: "",
      quantity: 1,
      price: 0,
      msp: 0,
      costPrice: 0,
    }])
    setIsSuccess(false)
    setSuccessData(null)
  }

  const handleCancel = async () => {
    if (!editSaleId && (hasDraft || hasMeaningfulJobCardData(draftData))) {
      const shouldDiscard = await confirm({
        title: "Discard this unfinished form?",
        description: "You have unsaved changes in this Job Card. Discarding will clear the saved draft.",
        confirmLabel: "Discard",
        cancelLabel: "Continue Editing",
        destructive: true,
      })
      if (!shouldDiscard) return
      clearDraft()
      resetForm()
    } else {
      if (onClose) onClose()
    }
  }

  const handleReset = async () => {
    if (!editSaleId && (hasDraft || hasMeaningfulJobCardData(draftData))) {
      const shouldDiscard = await confirm({
        title: "Reset form and discard draft?",
        description: "All entered information will be cleared and the saved draft will be deleted.",
        confirmLabel: "Discard Draft",
        cancelLabel: "Continue Editing",
        destructive: true,
      })
      if (!shouldDiscard) return
      resetForm()
    } else {
      resetForm()
    }
  }

  const calculateSubtotal = () => {
    return products.reduce((sum, p) => sum + (p.price * p.quantity), 0)
  }
  const subtotal = calculateSubtotal()
  const grandTotal = subtotal + (Number(courierPaidExtra) || 0)

  if (isSuccess && successData) {
    if (successData.showWhatsappConfirmation) {
      const addressParts = [
        shippingStreet,
        shippingArea,
        shippingLandmark,
        shippingCity,
        shippingDistrict,
        shippingState,
        shippingPincode
      ].filter(Boolean)
      
      return (
        <JobCardWhatsappConfirmation 
          saleId={successData.saleId}
          trackingId={successData.trackingId}
          deviceId={deviceId || 0}
          customerName={successData.saleData.customerName}
          customerPhone={successData.saleData.customerPhone}
          shippingAddress={addressParts.join(", ")}
          products={successData.saleData.products}
          totalAmount={grandTotal}
          onComplete={editSaleId && onClose ? onClose : resetForm}
        />
      )
    }

    return (
      <JobCardSuccess 
        trackingId={successData.trackingId} 
        saleId={successData.saleId} 
        onCreateNew={resetForm} 
      />
    )
  }

  if (isLoading && editSaleId) {
    return (
      <div className="flex flex-col items-center justify-center py-32 space-y-4 min-h-[50vh]">
        <Loader2 className="h-10 w-10 animate-spin text-primary" />
        <p className="text-sm font-medium text-slate-500">Loading Job Card data...</p>
      </div>
    )
  }

  return (
    <>
    <form onSubmit={handleSubmit} className="space-y-6 max-w-5xl mx-auto pb-24 w-full overflow-x-hidden">
      {/* Header */}
      <div>
        <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-gray-900">{editSaleId ? "Edit Job Card" : "Create Job Card"}</h1>
        <p className="text-muted-foreground text-xs sm:text-sm mt-0.5">Internal order {editSaleId ? "editing" : "creation"} screen without inventory/accounting updates</p>
      </div>

      <div className="space-y-6">
        {/* Customer Checkout Style Details */}
        <Card className="shadow-sm border-gray-200">
          <CardHeader className="border-b bg-gray-50/50 py-3 sm:py-4">
            <CardTitle className="text-base font-semibold flex items-center gap-2 text-gray-900">
              <User className="h-4 w-4 text-gray-500" /> Customer Information
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4 pt-4">
            {/* Type of customer */}
            <div className="space-y-2 pb-2 border-b border-gray-100">
              <Label className="text-xs font-semibold text-gray-700 flex items-center gap-1">
                Type of customer <span className="text-red-500">*</span>
              </Label>
              <RadioGroup
                value={typeOfSale}
                onValueChange={setTypeOfSale}
                className="flex items-center gap-6 pt-1"
              >
                <div className="flex items-center space-x-2 cursor-pointer">
                  <RadioGroupItem value="walk in" id="customer-type-walk-in" />
                  <Label htmlFor="customer-type-walk-in" className="text-sm font-medium text-gray-800 cursor-pointer">
                    Walk in
                  </Label>
                </div>
                <div className="flex items-center space-x-2 cursor-pointer">
                  <RadioGroupItem value="pre delivery" id="customer-type-pre-delivery" />
                  <Label htmlFor="customer-type-pre-delivery" className="text-sm font-medium text-gray-800 cursor-pointer">
                    Pre Delivery
                  </Label>
                </div>
                <div className="flex items-center space-x-2 cursor-pointer">
                  <RadioGroupItem value="cash on delivery" id="customer-type-cod" />
                  <Label htmlFor="customer-type-cod" className="text-sm font-medium text-gray-800 cursor-pointer">
                    Cash On Delivery
                  </Label>
                </div>
              </RadioGroup>
            </div>

            <div className="space-y-1">
              <Label className="text-xs text-gray-500">Select Existing Customer (Optional)</Label>
              <CustomerSelectSimple
                value={customerId}
                initialCustomerName={customerName}
                onChange={async (id, name, customerObj) => {
                  setCustomerId(id)
                  setCustomerName(name)
                  if (customerObj) {
                    setCustomerPhone(formatPhoneNumber(customerObj.phone || ""))
                    
                    if (id) {
                      const addrRes = await getCustomerAddresses(id)
                      if (addrRes.success && addrRes.data.length > 0) {
                        setCustomerAddresses(addrRes.data)
                        const defaultAddr = addrRes.data.find((a: any) => a.is_default) || addrRes.data[0]
                        setShippingCity(defaultAddr.city || "")
                        setShippingDistrict(defaultAddr.district || "")
                        setShippingState(defaultAddr.state || "")
                        setShippingStreet(defaultAddr.street || "")
                        setShippingArea(defaultAddr.area || "")
                        setShippingLandmark(defaultAddr.landmark || "")
                        setShippingAddressType(defaultAddr.address_type || "Home")
                        setShippingPincode(defaultAddr.pincode || "")
                        setShippingPhone(defaultAddr.phone || customerObj.phone || "")
                        return
                      }
                    }
                    
                    setCustomerAddresses([])
                    setShippingCity(customerObj.city || "")
                    setShippingDistrict(customerObj.district || "")
                    setShippingState(customerObj.state || "")
                    setShippingStreet(customerObj.street || "")
                    setShippingArea(customerObj.area || "")
                    setShippingLandmark(customerObj.landmark || "")
                    setShippingAddressType(customerObj.address_type || "Home")
                    setShippingPincode(customerObj.pincode || "")
                    setShippingPhone(customerObj.phone || "")
                  } else {
                    setCustomerAddresses([])
                  }
                }}
                onAddNew={() => {}}
                userId={deviceId || 1}
                showAddNewButton={false}
              />
            </div>
            
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1">
                <Label className="text-xs font-medium text-gray-700">Full Name <span className="text-red-500">*</span></Label>
                <Input 
                  value={customerName} 
                  onChange={(e) => smartCapChange(e, customerName, setCustomerName)} 
                  placeholder="e.g. John Doe"
                  required
                />
              </div>

              <div className="space-y-1">
                <Label className="text-xs font-medium text-gray-700 flex items-center gap-1">
                  <Phone className="h-3 w-3 text-gray-400" /> Contact Number
                </Label>
                <Input 
                  value={customerPhone} 
                  onChange={(e) => {
                    const val = e.target.value
                    setCustomerPhone(val)
                    if (!shippingPhone || shippingPhone === customerPhone) {
                      setShippingPhone(val)
                    }
                  }} 
                  onBlur={() => {
                    if (customerPhone) {
                      const formatted = formatPhoneNumber(customerPhone)
                      setCustomerPhone(formatted)
                      if (!shippingPhone || shippingPhone === customerPhone) {
                        setShippingPhone(formatted)
                      }
                    }
                  }}
                  placeholder="e.g. +971 50 1234567"
                />
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Shipping Address - Checkout Style */}
        <Card className="shadow-sm border-gray-200">
          <CardHeader className="border-b bg-gray-50/50 py-3 sm:py-4">
            <CardTitle className="text-base font-semibold flex items-center gap-2 text-gray-900">
              <MapPin className="h-4 w-4 text-gray-500" /> Shipping Address
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4 pt-4">
            {customerId && (
              <div className="space-y-3 mb-6 bg-gray-50 p-3 sm:p-4 rounded-lg border border-gray-100">
                <div className="flex items-center justify-between">
                  <Label className="text-sm font-semibold text-gray-700">Saved Addresses</Label>
                </div>
                
                {customerAddresses.length > 0 ? (
                  <div className="flex flex-nowrap sm:flex-wrap overflow-x-auto pb-2 gap-2.5 max-w-full">
                    {customerAddresses.map((addr: any) => {
                      const isSelected = 
                        shippingCity === (addr.city || "") && 
                        shippingStreet === (addr.street || "") &&
                        shippingPincode === (addr.pincode || "")
                      
                      return (
                        <div 
                          key={addr.id}
                          onClick={() => {
                            setShippingCity(addr.city || "")
                            setShippingDistrict(addr.district || "")
                            setShippingState(addr.state || "")
                            setShippingStreet(addr.street || "")
                            setShippingArea(addr.area || "")
                            setShippingLandmark(addr.landmark || "")
                            setShippingAddressType(addr.address_type || "Home")
                            setShippingPincode(addr.pincode || "")
                            setShippingPhone(addr.phone || customerPhone || "")
                          }}
                          className={`relative cursor-pointer border rounded-md p-3 text-left transition-all hover:border-gray-400 min-w-[170px] sm:min-w-[200px] shrink-0 ${
                            isSelected ? "border-black ring-1 ring-black bg-white" : "border-gray-200 bg-white"
                          }`}
                        >
                          <div className="flex items-center justify-between mb-1">
                            <span className="font-medium text-sm text-gray-900 flex items-center gap-1">
                              {addr.address_type || "Address"}
                              {addr.is_default && <span className="text-[10px] bg-black text-white px-1.5 py-0.5 rounded-sm ml-2">Default</span>}
                            </span>
                          </div>
                          <div className="text-xs text-gray-500 space-y-0.5">
                            <p className="truncate max-w-[150px]">{addr.street}</p>
                            <p>{addr.city}{addr.pincode ? `, ${addr.pincode}` : ""}</p>
                            <p className="flex items-center gap-1 mt-1"><Phone className="h-3 w-3" /> {addr.phone || customerPhone}</p>
                          </div>
                          
                          {!addr.is_default && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation()
                                handleSetDefaultAddress(addr.id)
                              }}
                              className="text-[10px] text-gray-400 hover:text-black mt-2 underline block"
                            >
                              Set as Default
                            </button>
                          )}
                        </div>
                      )
                    })}
                    
                    <button
                      type="button"
                      onClick={() => setIsAddAddressModalOpen(true)}
                      className="border border-dashed border-gray-300 rounded-md p-3 flex flex-col items-center justify-center text-gray-500 hover:bg-gray-100 hover:text-gray-900 transition-colors min-w-[140px] shrink-0"
                    >
                      <Plus className="h-5 w-5 mb-1" />
                      <span className="text-xs font-medium text-center">Add Secondary<br/>Address</span>
                    </button>
                  </div>
                ) : null}
              </div>
            )}
            
            <div className="mb-4">
              <Label className="text-sm font-semibold text-gray-700">Selected Address Details</Label>
            </div>

            <div className="space-y-1 mb-4">
              <Label className="text-xs font-medium text-gray-700 flex items-center gap-1">
                <Phone className="h-3 w-3 text-gray-400" /> Contact Number <span className="text-red-500">*</span>
              </Label>
              <Input 
                value={shippingPhone} 
                onChange={(e) => {
                  const val = e.target.value
                  setShippingPhone(val)
                  if (!customerPhone || customerPhone === shippingPhone) {
                    setCustomerPhone(val)
                  }
                }} 
                onBlur={() => {
                  if (shippingPhone) {
                    const formatted = formatPhoneNumber(shippingPhone)
                    setShippingPhone(formatted)
                    if (!customerPhone || customerPhone === shippingPhone) {
                      setCustomerPhone(formatted)
                    }
                  }
                }}
                placeholder="e.g. +971 50 1234567"
                required
              />
            </div>
            
            <div className="space-y-4">
              <div className="space-y-1">
                <Label className="text-xs font-medium text-gray-700 flex items-center gap-1">
                  Shopname / House name
                </Label>
                <Input 
                  value={shippingStreet} 
                  onChange={(e) => smartCapChange(e, shippingStreet, setShippingStreet)} 
                  placeholder="e.g. Al Madina Supermarket / Villa 34"
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs font-medium text-gray-700">Area</Label>
                <Input 
                  value={shippingArea} 
                  onChange={(e) => smartCapChange(e, shippingArea, setShippingArea)} 
                  placeholder="e.g. Al Qusais"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1">
                  <Label className="text-xs font-medium text-gray-700 flex items-center gap-1">
                    City
                  </Label>
                  <Input 
                    value={shippingCity} 
                    onChange={(e) => smartCapChange(e, shippingCity, setShippingCity)} 
                    placeholder="e.g. Dubai"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs font-medium text-gray-700">
                    Pincode <span className="text-red-500">*</span>
                  </Label>
                  <Input 
                    value={shippingPincode} 
                    onChange={(e) => setShippingPincode(e.target.value)} 
                    placeholder="e.g. 673001"
                    required
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1">
                  <Label className="text-xs font-medium text-gray-700">District</Label>
                  <Input 
                    value={shippingDistrict} 
                    onChange={(e) => smartCapChange(e, shippingDistrict, setShippingDistrict)} 
                    placeholder="e.g. Deira"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs font-medium text-gray-700">State</Label>
                  <Input 
                    value={shippingState} 
                    onChange={(e) => smartCapChange(e, shippingState, setShippingState)} 
                    placeholder="e.g. Dubai"
                  />
                </div>
              </div>

              <div className="space-y-1">
                <Label className="text-xs font-medium text-gray-700">Landmark</Label>
                <Input 
                  value={shippingLandmark} 
                  onChange={(e) => smartCapChange(e, shippingLandmark, setShippingLandmark)} 
                  placeholder="e.g. Near Mall of Emirates"
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs font-medium text-gray-700">Address Type</Label>
                <Select value={shippingAddressType} onValueChange={setShippingAddressType}>
                  <SelectTrigger className="w-full">
                    <SelectValue placeholder="Address Type" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="Home">Home</SelectItem>
                    <SelectItem value="Work">Work</SelectItem>
                    <SelectItem value="Other">Other</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Stock Warning Banner */}
      {(() => {
        const warnings = products
          .filter((p) => p.productId != null)
          .map((p) => {
            const matchedVariant = p.variantId && Array.isArray(p.productObj?.variants)
              ? p.productObj.variants.find((v: any) => Number(v.id) === Number(p.variantId))
              : null
            const availableStock = Number(
              matchedVariant?.stock ?? p.productObj?.stock ?? 0
            )
            const requestedQty = Number(p.quantity) || 0
            if (requestedQty > availableStock) {
              return `Insufficient stock (${availableStock} available) for ${p.productName || "product"}. Overselling allowed.`
            }
            return null
          })
          .filter(Boolean) as string[]

        if (warnings.length === 0) return null
        return (
          <div className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-800 flex flex-col gap-1">
            {warnings.map((msg, idx) => (
              <div key={idx} className="flex items-center gap-2">
                <AlertCircle className="h-4 w-4 shrink-0 text-amber-600" />
                <span>{msg}</span>
              </div>
            ))}
          </div>
        )
      })()}

      {/* Products Section */}
      <Card className="shadow-sm border-gray-200">
        <CardHeader className="border-b bg-gray-50/50 py-3 sm:py-4 flex flex-row items-center justify-between">
          <CardTitle className="text-base font-semibold text-gray-900">Product Line Items</CardTitle>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setIsComboModalOpen(true)}
              className="h-8 text-xs font-medium border-indigo-200 bg-indigo-50 text-indigo-700 hover:bg-indigo-100"
            >
              <Plus className="mr-1 h-3.5 w-3.5" /> Add Combo
            </Button>
            {canCreateProducts && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  const emptyRow = products.find((p) => !p.productId)
                  if (emptyRow) {
                    setActiveRowIdForNewProduct(emptyRow.id)
                  } else {
                    const newRowId = crypto.randomUUID()
                    setProducts([
                      ...products,
                      {
                        id: newRowId,
                        productId: null,
                        productName: "",
                        productObj: null,
                        variantId: null,
                        variantName: "",
                        quantity: 1,
                        price: 0,
                        msp: 0,
                        costPrice: 0,
                      },
                    ])
                    setActiveRowIdForNewProduct(newRowId)
                  }
                  setIsNewProductModalOpen(true)
                }}
                className="h-8 text-xs font-medium border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100"
              >
                <Plus className="mr-1 h-3.5 w-3.5" /> Add New Product
              </Button>
            )}
          </div>
        </CardHeader>
        <CardContent className="pt-4 space-y-4">
          
          {/* MOBILE LINE ITEMS CARD VIEW (< md) */}
          <div className="block md:hidden space-y-3">
            {products.map((product, idx) => (
              <div key={product.id} className="bg-slate-50/80 p-3 rounded-xl border border-slate-200 space-y-3 relative">
                <div className="flex items-center justify-between gap-2 border-b border-slate-200/80 pb-2">
                  <span className="text-xs font-bold text-slate-700">Item #{idx + 1}</span>
                  {products.length > 1 && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => removeProductRow(product.id)}
                      className="h-7 text-xs text-red-600 hover:text-red-700 hover:bg-red-50 px-2"
                    >
                      <Trash2 className="h-3.5 w-3.5 mr-1" /> Remove
                    </Button>
                  )}
                </div>

                <div className="space-y-1">
                  <Label className="text-xs font-medium text-slate-700">Select Product</Label>
                  <ProductSelectSimple
                    value={product.productId}
                    initialProductName={product.productName}
                    onChange={(id, name, price, ws, stock, obj) => handleProductSelect(product.id, id, name, price, ws, stock, obj)}
                    allowAddNew={canCreateProducts}
                    onAddNew={() => {
                      if (!canCreateProducts) return
                      setActiveRowIdForNewProduct(product.id)
                      setIsNewProductModalOpen(true)
                    }}
                    userId={deviceId || 1}
                    usePriceType="retail"
                    hideServiceIcon={true}
                  />
                </div>

                {product.productId && (
                  <div className="space-y-1">
                    <Label className="text-xs font-medium text-slate-700">Variant</Label>
                    <VariantSelect
                      variants={product.productObj?.variants || []}
                      value={product.variantId || undefined}
                      onChange={(vId, vName) => {
                        updateProductRow(product.id, "variantId", vId)
                        updateProductRow(product.id, "batchId", null)
                        updateProductRow(product.id, "variantName", vName)
                        
                        const variant = product.productObj?.variants?.find((v: any) => v.id === vId)
                        if (variant) {
                          if (variant.mrp || variant.price) {
                            updateProductRow(product.id, "price", Number(variant.mrp || variant.price))
                          }
                          if (variant.msp !== undefined) {
                            updateProductRow(product.id, "msp", Number(variant.msp))
                          }
                          if (variant.cost_price) {
                            updateProductRow(product.id, "costPrice", Number(variant.cost_price))
                          }
                        }
                      }}
                      disabled={!product.productId}
                    />
                  </div>
                )}

                <div className="grid grid-cols-2 gap-3 pt-1">
                  <div className="space-y-1">
                    <Label className="text-xs font-medium text-slate-700">Quantity</Label>
                    <Input
                      type="number"
                      min="1"
                      value={product.quantity}
                      onChange={(e) => updateProductRow(product.id, "quantity", parseInt(e.target.value) || 1)}
                      className="text-right text-xs"
                    />
                  </div>

                  <div className="space-y-1">
                    <Label className="text-xs font-medium text-slate-700">Selling Price</Label>
                    <Input
                      type="number"
                      min="0"
                      step="0.01"
                      value={product.price}
                      onChange={(e) => updateProductRow(product.id, "price", parseFloat(e.target.value) || 0)}
                      className="text-right text-xs"
                    />
                  </div>
                </div>

                <div className="flex items-center justify-between pt-2 border-t border-slate-200/80 text-xs">
                  <span className="text-slate-400">
                    MSP: {currency} {(parseFloat(String(product.msp || 0))).toFixed(2)}
                  </span>
                  <div className="text-right">
                    <span className="text-slate-500 font-medium">Total: </span>
                    <span className="font-bold text-slate-900">
                      {currency} {(parseFloat(String(product.price || 0)) * product.quantity).toFixed(2)}
                    </span>
                  </div>
                </div>
              </div>
            ))}
          </div>

          {/* DESKTOP LINE ITEMS TABLE VIEW (>= md) */}
          <div className="hidden md:block rounded-md border border-gray-200 overflow-hidden w-full">
            <div className="overflow-x-auto w-full">
              <table className="w-full min-w-[700px] text-sm">
                <thead className="bg-gray-50 text-gray-600 font-medium border-b border-gray-200">
                  <tr>
                    <th className="p-3 text-left w-[40%]">Product Search</th>
                    <th className="p-3 text-left w-[20%]">Variant</th>
                    <th className="p-3 text-right w-[10%]">Qty</th>
                    <th className="p-3 text-right w-[15%] text-xs font-normal text-gray-400">MSP</th>
                    <th className="p-3 text-right w-[15%]">MRP</th>
                    <th className="p-3 text-right w-[15%]">Total</th>
                    <th className="p-3 w-[50px]"></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {products.map((product) => (
                    <tr key={product.id} className="hover:bg-gray-50/30">
                      <td className="p-2">
                        <ProductSelectSimple
                          value={product.productId}
                          initialProductName={product.productName}
                          onChange={(id, name, price, ws, stock, obj) => handleProductSelect(product.id, id, name, price, ws, stock, obj)}
                          allowAddNew={canCreateProducts}
                          onAddNew={() => {
                            if (!canCreateProducts) return
                            setActiveRowIdForNewProduct(product.id)
                            setIsNewProductModalOpen(true)
                          }}
                          userId={deviceId || 1}
                          usePriceType="retail"
                          hideServiceIcon={true}
                        />
                      </td>
                      <td className="p-2">
                        <VariantSelect
                          variants={product.productObj?.variants || []}
                          value={product.variantId || undefined}
                          onChange={(vId, vName) => {
                            updateProductRow(product.id, "variantId", vId)
                            updateProductRow(product.id, "batchId", null)
                            updateProductRow(product.id, "variantName", vName)
                            
                            const variant = product.productObj?.variants?.find((v: any) => v.id === vId)
                            if (variant) {
                              if (variant.mrp || variant.price) {
                                updateProductRow(product.id, "price", Number(variant.mrp || variant.price))
                              }
                              if (variant.msp !== undefined) {
                                updateProductRow(product.id, "msp", Number(variant.msp))
                              }
                              if (variant.cost_price) {
                                updateProductRow(product.id, "costPrice", Number(variant.cost_price))
                              }
                            }
                          }}
                          disabled={!product.productId}
                        />
                      </td>
                      <td className="p-2">
                        <Input
                          type="number"
                          min="1"
                          value={product.quantity}
                          onChange={(e) => updateProductRow(product.id, "quantity", parseInt(e.target.value) || 1)}
                          className="text-right w-full"
                        />
                      </td>
                      <td className="p-2 text-right text-xs font-normal text-gray-400">
                        {currency} {(parseFloat(String(product.msp || 0))).toFixed(2)}
                      </td>
                      <td className="p-2">
                        <Input
                          type="number"
                          min="0"
                          step="0.01"
                          value={product.price}
                          onChange={(e) => updateProductRow(product.id, "price", parseFloat(e.target.value) || 0)}
                          className="text-right w-full"
                        />
                      </td>
                      <td className="p-2 text-right font-medium text-gray-900">
                        {currency} {(parseFloat(String(product.price || 0)) * product.quantity).toFixed(2)}
                      </td>
                      <td className="p-2 text-center">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          onClick={() => removeProductRow(product.id)}
                          className="text-gray-400 hover:text-red-600 hover:bg-red-50/50 h-8 w-8 rounded-md"
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <Button type="button" variant="outline" onClick={addProductRow} className="w-full border-dashed border-gray-300 hover:border-gray-400 hover:bg-gray-50/50">
            <Plus className="h-4 w-4 mr-2 text-gray-500" /> Add Product Row
          </Button>

          <SelectComboModal
            isOpen={isComboModalOpen}
            onClose={() => setIsComboModalOpen(false)}
            deviceId={deviceId ?? undefined}
            onAddComboItems={handleAddComboItems}
          />

          {/* Notes, Payment Details & Totals Section (Full Width Stack) */}
          <div className="space-y-4 pt-4 border-t border-gray-100">
            {/* Top: Order Notes / Instructions (Full Width) */}
            <div className="w-full">
              <Label className="text-xs font-medium text-gray-700 mb-1 block">Order Notes / Instructions</Label>
              <textarea
                className="flex min-h-[80px] w-full rounded-md border border-slate-200 bg-white px-3 py-2 text-sm ring-offset-white placeholder:text-slate-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-950 disabled:cursor-not-allowed disabled:opacity-50 resize-none"
                placeholder="Any special instructions for this order..."
                value={shippingNotes}
                onChange={(e) => setShippingNotes(e.target.value)}
              />
            </div>

            {/* Middle: Payment Details Section (Full Width) */}
            <div className="w-full p-4 bg-white rounded-lg border border-gray-200 shadow-sm">
              <SplitPaymentInput
                totalAmount={grandTotal}
                payments={payments}
                isEditMode={!!editSaleId}
                onChange={(updatedPayments, isValid) => {
                  setPayments(updatedPayments)
                  setIsPaymentValid(isValid)
                  const totalAlloc = updatedPayments.reduce((sum, p) => sum + (Number(p.amount) || 0), 0)
                  const sumPaid = updatedPayments.reduce((sum, p) => {
                    if (!editSaleId && isCodMethod(p.paymentMethod)) {
                      if (grandTotal > 0 && totalAlloc >= grandTotal) {
                        return sum
                      }
                      return sum + (Number(p.amount) || 0)
                    }
                    return sum + (Number(p.amount) || 0)
                  }, 0)
                  setReceivedAmount(sumPaid)
                  setBalanceAmount(Math.max(0, grandTotal - sumPaid))
                  if (updatedPayments.length > 0) {
                    setPaymentMethod(updatedPayments[0].paymentMethod || "UPI")
                  }
                }}
                paymentStatus={paymentStatus}
                onPaymentStatusChange={(newStatus) => {
                  setPaymentStatus(newStatus)
                }}
                currencySymbol={currency}
              />
            </div>

            {/* Bottom: Order Pricing Breakdown (Items Subtotal, Courier Charge, Grand Total - Full Width) */}
            <div className="w-full p-4 bg-gray-50/80 rounded-lg border border-gray-200 space-y-3">
              <div className="flex justify-between items-center text-xs text-gray-700">
                <span className="font-medium">Items Subtotal:</span>
                <span className="font-semibold text-gray-900">{currency} {subtotal.toFixed(2)}</span>
              </div>

              <div className="flex justify-between items-center text-xs text-gray-700">
                <Label htmlFor="courier-charge-input" className="font-medium cursor-pointer">Courier Charge:</Label>
                <div className="relative w-36">
                  <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-xs text-gray-500 font-medium">
                    {currency}
                  </span>
                  <Input
                    id="courier-charge-input"
                    type="number"
                    min="0"
                    step="0.01"
                    placeholder="0.00"
                    value={courierPaidExtra}
                    onChange={(e) => setCourierPaidExtra(e.target.value === "" ? "" : Number(e.target.value))}
                    className="h-8 pl-8 text-right text-xs bg-white border-gray-300 focus-visible:ring-gray-300"
                  />
                </div>
              </div>

              <div className="h-px bg-gray-200 w-full" />

              <div className="flex justify-between items-center font-bold text-sm sm:text-base text-gray-900 bg-blue-50/80 p-2.5 rounded-md border border-blue-100">
                <span className="text-blue-900 font-semibold">Grand Total:</span>
                <span className="text-blue-700 font-bold">{currency} {grandTotal.toFixed(2)}</span>
              </div>
            </div>
          </div>
          
        </CardContent>
      </Card>

      {/* Footer / Actions */}
      <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-4 border-t">
        {!editSaleId ? (
          <DraftIndicator status={draftStatus} hasDraft={hasDraft} lastSaved={lastSaved} />
        ) : <div />}
        
        <div className="flex flex-wrap sm:flex-nowrap items-center gap-2.5 w-full sm:w-auto justify-end">
          {onClose && (
            <Button 
              type="button" 
              variant="outline" 
              onClick={handleCancel}
              disabled={isLoading}
              className="flex-1 sm:flex-none text-xs sm:text-sm text-gray-600 border-gray-300 hover:bg-gray-50 h-10"
            >
              Cancel
            </Button>
          )}
          <Button 
            type="button" 
            variant="ghost" 
            onClick={handleReset}
            disabled={isLoading}
            className="flex-1 sm:flex-none text-xs sm:text-sm text-gray-500 hover:text-gray-700 h-10"
          >
            Reset
          </Button>
          <Button 
            type="submit" 
            size="lg" 
            disabled={isLoading}
            className={`w-full sm:w-auto min-w-[160px] sm:min-w-[180px] shadow-sm text-xs sm:text-sm font-semibold transition-all h-10 ${
              editSaleId 
                ? "bg-green-600 hover:bg-green-700 text-white" 
                : "bg-blue-600 hover:bg-blue-700 text-white"
            }`}
          >
            {isLoading ? (
              <><Loader2 className="mr-2 h-4 w-4 animate-spin" /> {editSaleId ? "Updating Sale..." : "Generating..."}</>
            ) : editSaleId ? (
              <><CheckCircle2 className="mr-2 h-4 w-4" /> Update Sale</>
            ) : (
              <><CheckCircle2 className="mr-2 h-4 w-4" /> Create Job Card</>
            )}
          </Button>
        </div>
      </div>

    </form>

    <Dialog open={isAddAddressModalOpen} onOpenChange={setIsAddAddressModalOpen}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Add Secondary Address</DialogTitle>
        </DialogHeader>
        <div className="space-y-4 py-4">
          <div className="space-y-1">
            <Label className="text-xs font-medium text-gray-700 flex items-center gap-1">
              <Phone className="h-3 w-3 text-gray-400" /> Phone Number <span className="text-red-500">*</span>
            </Label>
            <Input 
              value={newAddress.phone} 
              onChange={(e) => setNewAddress({ ...newAddress, phone: e.target.value })} 
              placeholder="e.g. +971501234567"
            />
          </div>
          
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-1">
              <Label className="text-xs font-medium text-gray-700">Location / City <span className="text-red-500">*</span></Label>
              <Input 
                value={newAddress.city} 
                onChange={(e) => setNewAddress({ ...newAddress, city: e.target.value })} 
                placeholder="e.g. Dubai"
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs font-medium text-gray-700">Pincode / ZIP</Label>
              <Input 
                value={newAddress.pincode} 
                onChange={(e) => setNewAddress({ ...newAddress, pincode: e.target.value })} 
                placeholder="e.g. 00000"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-1">
              <Label className="text-xs font-medium text-gray-700">District</Label>
              <Input 
                value={newAddress.district} 
                onChange={(e) => setNewAddress({ ...newAddress, district: e.target.value })} 
                placeholder="e.g. Deira"
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs font-medium text-gray-700">State / Region</Label>
              <Input 
                value={newAddress.state} 
                onChange={(e) => setNewAddress({ ...newAddress, state: e.target.value })} 
                placeholder="e.g. Dubai"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-1">
              <Label className="text-xs font-medium text-gray-700">Shopname / House name</Label>
              <Input 
                value={newAddress.street} 
                onChange={(e) => setNewAddress({ ...newAddress, street: e.target.value })} 
                placeholder="e.g. Flat 302, Sheikh Zayed Rd"
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs font-medium text-gray-700">Area</Label>
              <Input 
                value={newAddress.area} 
                onChange={(e) => setNewAddress({ ...newAddress, area: e.target.value })} 
                placeholder="e.g. Al Qusais"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-1">
              <Label className="text-xs font-medium text-gray-700">Landmark</Label>
              <Input 
                value={newAddress.landmark} 
                onChange={(e) => setNewAddress({ ...newAddress, landmark: e.target.value })} 
                placeholder="e.g. Near Metro Station"
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs font-medium text-gray-700">Address Type</Label>
              <Select 
                value={newAddress.address_type} 
                onValueChange={(v) => setNewAddress({ ...newAddress, address_type: v })}
              >
                <SelectTrigger>
                  <SelectValue placeholder="Select type" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="Home">Home</SelectItem>
                  <SelectItem value="Work">Work</SelectItem>
                  <SelectItem value="Office">Office</SelectItem>
                  <SelectItem value="Other">Other</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="flex items-center gap-2 mt-4 pt-2 border-t">
            <input 
              type="checkbox" 
              id="is_default_new"
              checked={newAddress.is_default}
              onChange={(e) => setNewAddress({ ...newAddress, is_default: e.target.checked })}
              className="rounded border-gray-300"
            />
            <Label htmlFor="is_default_new" className="text-sm cursor-pointer">Make this default address</Label>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => setIsAddAddressModalOpen(false)}>Cancel</Button>
          <Button 
            onClick={handleSaveNewAddress}
            disabled={isSubmittingAddress || !newAddress.phone || !newAddress.city}
          >
            {isSubmittingAddress ? <Loader2 className="h-4 w-4 animate-spin" /> : "Save Address"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    {/* Add New Product Modal */}
    {canCreateProducts && (
    <NewProductModal
      isOpen={isNewProductModalOpen}
      onClose={() => {
        setIsNewProductModalOpen(false)
        setActiveRowIdForNewProduct(null)
      }}
      onSuccess={handleProductCreated}
      userId={deviceId || 1}
      elevated={true}
    />
    )}
    {ConfirmDialog}
    </>
  )
}

