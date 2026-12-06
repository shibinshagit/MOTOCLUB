"use client"

import type React from "react"

import { useState, useEffect, useRef } from "react"
import { Dialog, DialogContent, DialogTitle, DialogHeader } from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import {
  Plus,
  Trash2,
  Loader2,
  Barcode,
  Receipt,
  User,
  CreditCard,
  CheckCircle2,
  XCircle,
  ChevronsUpDown,
  Wrench,
  Package,
} from "lucide-react"
import { useToast } from "@/components/ui/use-toast"
import CustomerSelectSimple from "./customer-select-simple"
import ProductSelectSimple from "./product-select-simple"
import NewCustomerModal from "./new-customer-modal"
import NewProductModal from "./new-product-modal"
import NewServiceModal from "../services/new-service-modal"
import { getSaleDetails, updateSale } from "@/app/actions/sale-actions"
import { getProductByBarcode } from "@/app/actions/product-actions"
import { getDeviceCurrency } from "@/app/actions/dashboard-actions"
import SaleShippingSection from "./sale-shipping-section"
import { mapSaleShippingFromRecord, type SaleShippingInput, DEFAULT_SALE_SHIPPING } from "@/lib/sale-shipping"
import { Card, CardContent, CardHeader } from "@/components/ui/card"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { FormAlert } from "@/components/ui/form-alert"
import { useSelector } from "react-redux"
import { selectDeviceId } from "@/store/slices/deviceSlice"
import { selectActiveStaff } from "@/store/slices/staffSlice"

import { format } from "date-fns"
import { CalendarIcon } from "lucide-react"
import { Calendar } from "@/components/ui/calendar"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { cn, parseSaleDateTime } from "@/lib/utils"

interface EditSaleModalProps {
  isOpen: boolean
  onClose: () => void
  saleId: number
  userId: number
  companyId?: number
  currency?: string
}

interface ProductRow {
  id: string
  productId: number | null
  productName: string
  quantity: number
  price: number
  cost?: number
  stock?: number
  total: number
  originalItemId?: number // For tracking existing items
  notes?: string
  isService?: boolean // Track if this is a service
  serviceId?: number // For services
  productVariantId?: number | null
  variantName?: string | null
  batchId?: number | null
  batchNumber?: string | null
  isBatchManaged?: boolean
}

export default function EditSaleModal({ isOpen, onClose, saleId, userId, companyId, currency: propCurrency }: EditSaleModalProps) {
  const deviceId = useSelector(selectDeviceId)
  const activeStaff = useSelector(selectActiveStaff)

  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [currency, setCurrency] = useState(propCurrency || "QAR")

  const [date, setDate] = useState<Date>(new Date())
  const [customerId, setCustomerId] = useState<number | null>(null)
  const [customerName, setCustomerName] = useState<string>("")
  const [status, setStatus] = useState<string>("Completed")
  const [paymentMethod, setPaymentMethod] = useState<string>("Cash")
  const [products, setProducts] = useState<ProductRow[]>([])
  const [subtotal, setSubtotal] = useState(0)
  const [discountAmount, setDiscountAmount] = useState(0)
  const [taxRate, setTaxRate] = useState(0)
  const [taxAmount, setTaxAmount] = useState(0)
  const [totalAmount, setTotalAmount] = useState(0)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [barcodeInput, setBarcodeInput] = useState("")
  const [isBarcodeProcessing, setIsBarcodeProcessing] = useState(false)
  const [lastBarcodeProcessed, setLastBarcodeProcessed] = useState("")
  const barcodeInputRef = useRef<HTMLInputElement>(null)
  const [formAlert, setFormAlert] = useState<{ type: "success" | "error" | "warning"; message: string } | null>(null)
  const [barcodeAlert, setBarcodeAlert] = useState<{ type: "success" | "error" | "warning"; message: string } | null>(
    null,
  )
  const [originalStatus, setOriginalStatus] = useState<string>("")
  const [scanStatus, setScanStatus] = useState<"idle" | "processing" | "success" | "error">("idle")
  const barcodeTimeoutRef = useRef<NodeJS.Timeout | null>(null)

  const [receivedAmount, setReceivedAmount] = useState(0)
  const [advanceAmount, setAdvanceAmount] = useState(0)
  const [paymentStatus, setPaymentStatus] = useState<string>("Pending")
  const [saleType, setSaleType] = useState<string>("")

  // Shipping state
  const [shipping, setShipping] = useState<SaleShippingInput>(DEFAULT_SALE_SHIPPING)
  const [saleDeviceId, setSaleDeviceId] = useState<number | null>(null)

  // Staff state with Redux integration
  const [staffId, setStaffId] = useState<number | null>(null)

  // Auto-dismiss form alerts after 5 seconds
  useEffect(() => {
    if (formAlert) {
      const timer = setTimeout(() => {
        setFormAlert(null)
      }, 5000)
      return () => clearTimeout(timer)
    }
  }, [formAlert])

  // Auto-dismiss barcode alerts after 5 seconds
  useEffect(() => {
    if (barcodeAlert) {
      const timer = setTimeout(() => {
        setBarcodeAlert(null)
      }, 5000)
      return () => clearTimeout(timer)
    }
  }, [barcodeAlert])

  // Modals for adding new customer/product/service
  const [isNewCustomerModalOpen, setIsNewCustomerModalOpen] = useState(false)
  const [isNewProductModalOpen, setIsNewProductModalOpen] = useState(false)
  const [isNewServiceModalOpen, setIsNewServiceModalOpen] = useState(false)
  const [isNotFoundModalOpen, setIsNotFoundModalOpen] = useState(false)
  const [newProductBarcode, setNewProductBarcode] = useState("")

  const { toast } = useToast()

  // Clear form alert when modal opens/closes
  useEffect(() => {
    if (isOpen) {
      setFormAlert(null)
      setBarcodeAlert(null)
    }
  }, [isOpen])

  // Fetch sale details when modal opens
  useEffect(() => {
    const fetchSaleDetails = async () => {
      if (!saleId || !isOpen) return

      try {
        setIsLoading(true)
        setFormAlert(null)
        setBarcodeAlert(null)

        // Get currency if not provided as prop
        if (!propCurrency) {
          try {
            const deviceCurrency = await getDeviceCurrency(userId)
            setCurrency(deviceCurrency)
          } catch (err) {
            console.error("Error fetching currency:", err)
          }
        }

        const result = await getSaleDetails(saleId)

        if (result.success && result.data) {
          const { sale, items } = result.data

          // Set sale data with accurate date and entry time
          setDate(parseSaleDateTime(sale))
          setCustomerId(sale.customer_id)
          setCustomerName(sale.customer_name || sale.customer_name_override || "")
          setDiscountAmount(Number(sale.discount) || 0)
          setReceivedAmount(Number(sale.received_amount) || 0)
          setAdvanceAmount(Number(sale.advance_amount) || 0)
          setSaleType(sale.sale_type || "")
          const rawPs = sale.payment_status || "Pending"
          const capPs = rawPs.toUpperCase() === "COD" ? "COD" : rawPs.charAt(0).toUpperCase() + rawPs.slice(1).toLowerCase()
          const validPs = ["Pending", "Credit", "Partial", "Paid", "COD"].includes(capPs) ? capPs : "Pending"
          setPaymentStatus(validPs)
          setStatus(sale.status || "Completed")
          setOriginalStatus(sale.status || "Completed")
          setSaleDeviceId(sale.device_id || null)

          // Set staff information from sale data or use active staff from Redux
          if (sale.staff_id) {
            setStaffId(sale.staff_id)
          } else if (activeStaff) {
            setStaffId((activeStaff as any).id)
          }

          setPaymentMethod(sale.payment_method || "Cash")

          setTotalAmount(Number(sale.total_amount) || 0)

          // Calculate subtotal from items
          const calculatedSubtotal = items.reduce((sum: number, item: any) => sum + item.quantity * item.price, 0)
          setSubtotal(calculatedSubtotal)

          // Set tax values if available
          setTaxRate(Number(sale.tax_rate) || 0)
          setTaxAmount(Number(sale.tax) || 0)

          // Set shipping
          setShipping(mapSaleShippingFromRecord(sale))

          // Set product rows - properly handle both products and services with actual costs
          const productRows = items.map((item: any) => {
            const isService = !!item.service_name // Check if it's a service

            return {
              id: crypto.randomUUID(),
              productId: item.product_id, // This could be either product_id or service_id
              productName: item.service_name || item.product_name, // Use service_name if available
              quantity: item.quantity,
              price: item.price,
              cost: item.actual_cost || item.cost || 0, // Use the actual cost from sale_items, not product wholesale
              stock: isService ? 999 : item.stock || 0, // Services have unlimited stock
              total: item.quantity * item.price,
              originalItemId: item.id,
              notes: item.notes || "",
              isService: isService,
              serviceId: isService ? item.product_id : undefined, // Store service ID separately
              productVariantId: item.product_variant_id,
              variantName: item.variant_name,
              batchId: item.batch_id,
              batchNumber: item.batch_number,
              isBatchManaged: item.is_batch_managed,
            }
          })

          setProducts(
            productRows.length > 0
              ? productRows
              : [
                  {
                    id: crypto.randomUUID(),
                    productId: null,
                    productName: "",
                    quantity: 1,
                    price: 0,
                    cost: 0,
                    stock: 0,
                    total: 0,
                    notes: "",
                    isService: false,
                  },
                ],
          )
        } else {
          setError(result.message || "Failed to load sale details")
          setFormAlert({
            type: "error",
            message: result.message || "Failed to load sale details",
          })
        }
      } catch (error) {
        console.error("Error fetching sale details:", error)
        setError("An error occurred while loading sale details")
        setFormAlert({
          type: "error",
          message: "An error occurred while loading sale details",
        })
      } finally {
        setIsLoading(false)
      }
    }

    fetchSaleDetails()
  }, [saleId, isOpen, userId, propCurrency, activeStaff])

  // Add keyboard shortcut for barcode focus
  useEffect(() => {
    if (!isOpen) return

    const handleKeyDown = (e: KeyboardEvent) => {
      // Alt+S shortcut to focus barcode input
      if (e.altKey && e.key.toLowerCase() === "s") {
        e.preventDefault()
        if (barcodeInputRef.current) {
          barcodeInputRef.current.focus()
        }
      }
    }

    document.addEventListener("keydown", handleKeyDown)
    return () => {
      document.removeEventListener("keydown", handleKeyDown)
    }
  }, [isOpen])

  // Calculate totals whenever products or discount or tax or shipping changes
  useEffect(() => {
    const newSubtotal = products.reduce((sum, product) => sum + product.total, 0)
    setSubtotal(newSubtotal)

    // Calculate tax amount based on subtotal - discount
    const afterDiscount = Math.max(0, newSubtotal - discountAmount)
    const newTaxAmount = afterDiscount * (taxRate / 100)
    setTaxAmount(newTaxAmount)

    // Include courier charge in total (applies for ship fulfillment type)
    const courierExtra = shipping?.fulfillmentType === "ship" ? Number(shipping?.courierPaidExtra) || 0 : 0

    // Calculate total: subtotal - discount + tax + courier charge
    setTotalAmount(afterDiscount + newTaxAmount + courierExtra)
  }, [products, discountAmount, taxRate, shipping])


  // Auto-calculate received amount based on paymentStatus
  useEffect(() => {
    if (paymentStatus === "Paid") {
      setReceivedAmount(totalAmount)
    } else if (paymentStatus === "Pending" || paymentStatus === "COD") {
      setReceivedAmount(0)
    } else if (paymentStatus === "Credit" || paymentStatus === "Partial") {
      if (receivedAmount > totalAmount) {
        setReceivedAmount(totalAmount)
      }
    }
  }, [paymentStatus, totalAmount])

  // Add a new product row
  const addProductRow = () => {
    setProducts([
      ...products,
      {
        id: crypto.randomUUID(),
        productId: null,
        productName: "",
        quantity: 1,
        price: 0,
        cost: 0,
        stock: 0,
        total: 0,
        notes: "",
        isService: false,
      },
    ])
  }

  // Remove a product row
  const removeProductRow = (id: string) => {
    if (products.length > 1) {
      setProducts(products.filter((product) => product.id !== id))
    }
  }

  // Update product row
  const updateProductRow = (id: string, updates: Partial<ProductRow>) => {
    setProducts(
      products.map((product) => {
        if (product.id === id) {
          const updatedProduct = { ...product, ...updates }

          // Recalculate total if quantity or price changed
          if (updates.quantity !== undefined || updates.price !== undefined) {
            updatedProduct.total = updatedProduct.quantity * updatedProduct.price
          }
          return updatedProduct
        }
        return product
      }),
    )
  }

  // Handle product/service selection
  const handleProductSelect = (
    id: string,
    productId: number,
    productName: string,
    price: number,
    wholesalePrice?: number,
    stock?: number,
  ) => {
    // Check if this is a service (stock = 999 indicates service)
    const isService = stock === 999

    updateProductRow(id, {
      productId,
      productName,
      price,
      cost: wholesalePrice || 0,
      stock: stock || 0,
      total: (products.find((p) => p.id === id)?.quantity || 1) * price,
      isService: isService,
      serviceId: isService ? productId : undefined,
    })

    // Check if we need to add a new empty row
    const hasEmptyRow = products.some((p) => p.productId === null)
    if (!hasEmptyRow) {
      addProductRow()
    }

    // Focus back on barcode input after product selection
    setTimeout(() => {
      if (barcodeInputRef.current) {
        barcodeInputRef.current.focus()
      }
    }, 100)
  }

  // Handle new customer added
  const handleNewCustomer = (customerId: number, customerName: string) => {
    setCustomerId(customerId)
    setCustomerName(customerName)
    setIsNewCustomerModalOpen(false)

    // Focus back on barcode input
    setTimeout(() => {
      if (barcodeInputRef.current) {
        barcodeInputRef.current.focus()
      }
    }, 100)
  }

  // Handle new product added
  const handleNewProduct = (
    productId: number,
    productName: string,
    price: number,
    wholesalePrice?: number,
    stock?: number,
  ) => {
    // Find the first empty product row or the last one
    const targetRow = products.find((p) => !p.productId) || products[products.length - 1]

    if (targetRow) {
      updateProductRow(targetRow.id, {
        productId,
        productName,
        price,
        cost: wholesalePrice || 0,
        stock: stock || 0,
        total: targetRow.quantity * price,
        isService: false,
      })
    } else {
      // If no empty row, add a new one
      setProducts([
        ...products,
        {
          id: crypto.randomUUID(),
          productId,
          productName,
          quantity: 1,
          price,
          cost: wholesalePrice || 0,
          stock: stock || 0,
          total: price,
          notes: "",
          isService: false,
        },
      ])
    }

    setIsNewProductModalOpen(false)
    setIsNotFoundModalOpen(false)
    setNewProductBarcode("")

    // Focus back on barcode input
    setTimeout(() => {
      if (barcodeInputRef.current) {
        barcodeInputRef.current.focus()
      }
    }, 100)
  }

  // Handle new service added
  const handleNewService = (serviceId: number, serviceName: string, price: number) => {
    // Find the first empty product row or the last one
    const targetRow = products.find((p) => !p.productId) || products[products.length - 1]

    if (targetRow) {
      updateProductRow(targetRow.id, {
        productId: serviceId,
        productName: serviceName,
        price,
        cost: 0, // Services start with 0 cost but can be edited
        stock: 999, // Services don't have stock limits
        total: targetRow.quantity * price,
        isService: true,
        serviceId: serviceId,
      })
    } else {
      // If no empty row, add a new one
      setProducts([
        ...products,
        {
          id: crypto.randomUUID(),
          productId: serviceId,
          productName: serviceName,
          quantity: 1,
          price,
          cost: 0, // Services start with 0 cost but can be edited
          stock: 999, // Services don't have stock limits
          total: price,
          notes: "",
          isService: true,
          serviceId: serviceId,
        },
      ])
    }

    setIsNewServiceModalOpen(false)

    // Focus back on barcode input
    setTimeout(() => {
      if (barcodeInputRef.current) {
        barcodeInputRef.current.focus()
      }
    }, 100)
  }

  const handleProductScanned = (
    productId: number,
    productName: string,
    price: number,
    wholesalePrice?: number,
    stock?: number,
  ) => {
    // Check if stock is low or negative
    if (stock !== undefined && stock <= 0) {
      setBarcodeAlert({
        type: "warning",
        message: `${productName} stock is shortage (${stock}). Overselling enabled.`,
      })
    }

    // Find if product already exists in the list
    const existingProductIndex = products.findIndex((p) => p.productId === productId && !p.isService)

    if (existingProductIndex >= 0) {
      // If product exists, increment quantity
      const updatedProducts = [...products]
      const product = updatedProducts[existingProductIndex]
      const newQuantity = product.quantity + 1

      if (stock !== undefined && newQuantity > stock) {
        setBarcodeAlert({
          type: "warning",
          message: `Insufficient stock (${stock} available) for ${productName}. Overselling allowed.`,
        })
      }

      updatedProducts[existingProductIndex] = {
        ...product,
        quantity: newQuantity,
        total: newQuantity * (Number(price) || 0),
      }

      setProducts(updatedProducts)
      return true
    } else {
      // If product doesn't exist, add it
      const newProduct = {
        id: crypto.randomUUID(),
        productId,
        productName,
        quantity: 1,
        price,
        cost: wholesalePrice || 0,
        stock: stock || 0,
        total: price,
        notes: "",
        isService: false,
      }
      setProducts([...products, newProduct])

      // Check if we need to add a new empty row
      const hasEmptyRow = products.some((p) => p.productId === null)
      if (!hasEmptyRow) {
        addProductRow()
      }

      return true
    }
  }

  // Update the handleBarcodeInput function to auto-submit like in add sale
  const handleBarcodeInput = async (barcode: string) => {
    // Prevent processing the same barcode multiple times
    if (barcode === lastBarcodeProcessed || !barcode.trim()) return

    setLastBarcodeProcessed(barcode)
    setIsBarcodeProcessing(true)
    setBarcodeAlert(null)
    setScanStatus("processing")

    try {
      // Call the server action to get product by barcode
      const result = await getProductByBarcode(barcode.trim(), userId)

      if (result.success && result.data) {
        // Add the product to the cart using the existing function
        const added = handleProductScanned(
          result.data.id,
          result.data.name,
          result.data.price,
          result.data.wholesale_price,
          result.data.stock,
        )

        if (added) {
          setBarcodeAlert({
            type: "success",
            message: `Added ${result.data.name} to the sale`,
          })
          setScanStatus("success")
        } else {
          setBarcodeAlert({
            type: "error",
            message: "Failed to add product to cart",
          })
          setScanStatus("error")
        }
      } else {
        // Product not found
        setBarcodeAlert({
          type: "error",
          message: "No product found with this barcode",
        })

        // Save barcode for potential new product
        setNewProductBarcode(barcode)

        // Show not found modal
        setIsNotFoundModalOpen(true)
        setScanStatus("error")
      }
    } catch (error) {
      console.error("Error scanning barcode:", error)
      setBarcodeAlert({
        type: "error",
        message: "Failed to process barcode",
      })
      setScanStatus("error")
    } finally {
      // Clear the input for the next scan
      setBarcodeInput("")
      setIsBarcodeProcessing(false)

      // Reset the last processed barcode after a delay to prevent duplicate scans
      setTimeout(() => {
        setLastBarcodeProcessed("")
        setScanStatus("idle")
      }, 500)

      // Re-focus the input for the next scan
      if (barcodeInputRef.current) {
        barcodeInputRef.current.focus()
      }
    }
  }

  // Add the timeout functionality for barcode input
  useEffect(() => {
    return () => {
      if (barcodeTimeoutRef.current) {
        clearTimeout(barcodeTimeoutRef.current)
      }
    }
  }, [])

  // Handle form submission
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()

    const validItems = products
      .filter((p) => p.productId !== null)
      .map((p) => ({
        id: p.originalItemId, // Include the sale_item id for existing items
        productId: p.productId,
        quantity: p.quantity,
        price: p.price,
        wholesalePrice: p.cost, // Use the cost from the form (could be edited)
        cost: p.cost, // Include cost for both products and services
        notes: p.notes,
        isService: p.isService,
        serviceId: p.serviceId,
        productVariantId: p.productVariantId,
        batchId: p.batchId,
        allocations: (p as any).allocations?.length
          ? (p as any).allocations
          : p.batchId
          ? [{ batchId: p.batchId, quantity: p.quantity, costPrice: p.cost || 0, sellingPrice: p.price }]
          : [],
      }))

    if (validItems.length === 0) {
      setFormAlert({
        type: "error",
        message: "Please add at least one item to the sale",
      })
      return
    }

    // Validate received amount for credit/partial sales
    if ((status === "Credit" || paymentStatus === "Credit" || paymentStatus === "Partial") && receivedAmount > totalAmount) {
      setFormAlert({
        type: "error",
        message: `Received amount (${receivedAmount}) cannot be greater than total amount (${totalAmount})`,
      })
      return
    }

    if (!staffId) {
      setFormAlert({
        type: "error",
        message: "Please select a staff member",
      })
      return
    }

    const isJobCard =
      saleType === "job_card" ||
      String(shipping?.trackingId || "").startsWith("JC-") ||
      String(shipping?.trackingId || "").startsWith("DOD")

    const hasCustomer = Boolean(
      (customerId && Number(customerId) > 0) ||
      (customerName && typeof customerName === "string" && customerName.trim().length > 0)
    )
    if (!hasCustomer) {
      let errorMsg = "Please select a customer for the sale."
      if (isJobCard) {
        errorMsg = "Please select a customer for the job card."
      } else if (paymentStatus === "Credit") {
        errorMsg = "Please select a customer for a credit sale."
      } else if (paymentStatus === "Partial") {
        errorMsg = "Please select a customer for a partial sale."
      } else if (paymentStatus === "Pending") {
        errorMsg = "Please select a customer for a pending sale."
      } else if (paymentStatus === "COD") {
        errorMsg = "Please select a customer for a COD sale."
      } else if (paymentStatus === "Paid" || paymentStatus === "Completed") {
        errorMsg = "Please select a customer for a paid sale."
      }
      setFormAlert({
        type: "error",
        message: errorMsg,
      })
      return
    }

    setIsSubmitting(true)

    try {
      // Use the actual received amount entered by the user
      let finalReceivedAmount = receivedAmount

      // Determine payment status strictly based on selected paymentStatus
      let newPaymentStatus = paymentStatus

      if (newPaymentStatus === "Paid") {
        finalReceivedAmount = totalAmount
      } else if (newPaymentStatus === "Pending" || newPaymentStatus === "Credit" || newPaymentStatus === "COD") {
        finalReceivedAmount = 0
      } else if (newPaymentStatus === "Partial") {
        if (finalReceivedAmount >= totalAmount && totalAmount > 0) {
          newPaymentStatus = "Paid"
          finalReceivedAmount = totalAmount
        } else if (finalReceivedAmount <= 0) {
          newPaymentStatus = "Pending"
          finalReceivedAmount = 0
        }
      }

      const derivedEditStatus =
        newPaymentStatus === "Paid"
          ? "Completed"
          : newPaymentStatus === "Credit"
          ? "Credit"
          : newPaymentStatus === "Partial"
          ? "Partial"
          : "Pending"

      // Prepare the sale data with payment method
      const saleData = {
        id: saleId,
        customerId: customerId || null,
        customerName: customerName || null,
        userId: userId,
        deviceId: deviceId,
        items: validItems,
        status: derivedEditStatus, // Map dropdown directly to fulfillment status
        paymentStatus: newPaymentStatus,
        paymentMethod: paymentMethod,
        saleDate: date?.toISOString() || new Date().toISOString(),
        originalStatus: originalStatus,
        discount: discountAmount,
        taxRate: taxRate,
        receivedAmount: finalReceivedAmount,
        advanceAmount: advanceAmount,
        staffId: staffId,
        ...shipping, // Include shipping fields so they aren't wiped
      }

      const result = await updateSale(saleData)

      if (result.success) {
        toast({
          title: "Success",
          description: "Sale updated successfully",
        })
        onClose()
      } else {
        setFormAlert({
          type: "error",
          message: result.message || "Failed to update the sale",
        })
      }
    } catch (error) {
      console.error("Sale update error:", error)
      setFormAlert({
        type: "error",
        message: "An unexpected error occurred",
      })
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <>
      <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
        <DialogContent className="max-w-full max-h-[95vh] w-[98vw] h-[95vh] overflow-hidden p-0 bg-white">
          <div className="flex h-full flex-col">
            {/* Header */}
            <div className="bg-gradient-to-r from-blue-600 to-blue-700 text-white p-4 flex justify-between items-center">
              <div className="flex items-center gap-2">
                <Receipt className="h-5 w-5" />
                <DialogTitle className="text-xl font-bold text-white">Edit Sale #{saleId}</DialogTitle>
              </div>
            </div>

            {/* Form alert */}
            {formAlert && (
              <div className="px-4 pt-4">
                <FormAlert type={formAlert.type} message={formAlert.message} />
              </div>
            )}

            {/* Barcode alert */}
            {barcodeAlert && (
              <div className="px-4 pt-4">
                <FormAlert type={barcodeAlert.type} message={barcodeAlert.message} />
              </div>
            )}

            {isLoading ? (
              <div className="flex justify-center items-center py-12">
                <Loader2 className="h-8 w-8 animate-spin text-blue-600" />
              </div>
            ) : error ? (
              <div className="text-center py-8 text-red-500">{error}</div>
            ) : (
              <div className="flex flex-col md:flex-row h-[calc(90vh-80px)] overflow-hidden">
                {/* Left side - Products */}
                <div className="md:w-2/3 flex flex-col h-full overflow-hidden border-r border-gray-200">
                  {/* Barcode scanner section */}
                  <div className="p-3 bg-gray-50 border-b border-gray-200">
                    <div className="flex items-center gap-2">
                      <div className="relative flex-1">
                        <Barcode className="absolute left-2.5 top-2.5 h-4 w-4 text-gray-500" />
                        <Input
                          id="barcode-input"
                          ref={barcodeInputRef}
                          placeholder="Scan barcode or search product..."
                          className={`pl-8 transition-all duration-200 ${
                            scanStatus === "processing"
                              ? "border-yellow-500 bg-yellow-50"
                              : scanStatus === "success"
                                ? "border-green-500 bg-green-50"
                                : scanStatus === "error"
                                  ? "border-red-500 bg-red-50"
                                  : "border-blue-200 focus:border-blue-500"
                          }`}
                          value={barcodeInput}
                          onChange={(e) => {
                            const value = e.target.value
                            setBarcodeInput(value)

                            if (barcodeTimeoutRef.current) {
                              clearTimeout(barcodeTimeoutRef.current)
                            }

                            if (value.trim() && !isBarcodeProcessing) {
                              barcodeTimeoutRef.current = setTimeout(() => {
                                handleBarcodeInput(value)
                              }, 300)
                            }
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault()
                              if (barcodeInput.trim()) {
                                handleBarcodeInput(barcodeInput)
                              }
                            }
                          }}
                          autoFocus
                        />
                        {scanStatus === "processing" && (
                          <div className="absolute right-2.5 top-2.5">
                            <svg
                              className="animate-spin h-4 w-4 text-yellow-500"
                              xmlns="http://www.w3.org/2000/svg"
                              fill="none"
                              viewBox="0 0 24 24"
                            >
                              <circle
                                className="opacity-25"
                                cx="12"
                                cy="12"
                                r="10"
                                stroke="currentColor"
                                strokeWidth="4"
                              ></circle>
                              <path
                                className="opacity-75"
                                fill="currentColor"
                                d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
                              ></path>
                            </svg>
                          </div>
                        )}
                        {scanStatus === "success" && (
                          <CheckCircle2 className="absolute right-2.5 top-2.5 h-4 w-4 text-green-500" />
                        )}
                        {scanStatus === "error" && (
                          <XCircle className="absolute right-2.5 top-2.5 h-4 w-4 text-red-500" />
                        )}
                      </div>
                      <Button
                        type="button"
                        onClick={() => {
                          if (barcodeInput.trim()) {
                            handleBarcodeInput(barcodeInput)
                          }
                        }}
                        disabled={isBarcodeProcessing || !barcodeInput}
                        className="bg-blue-600 hover:bg-blue-700 text-white"
                      >
                        Add
                      </Button>
                    </div>
                  </div>

                  {/* Products table */}
                  <div className="flex-1 overflow-hidden flex flex-col">
                    <div className="flex items-center justify-between p-3 bg-gray-100 border-b border-gray-200">
                      <h3 className="font-medium text-gray-800">Products & Services</h3>
                      <div className="flex gap-2">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => setIsNewServiceModalOpen(true)}
                          className="flex items-center gap-1 border-green-300 hover:bg-green-50"
                        >
                          <Wrench className="h-4 w-4 text-green-600" /> New Service
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => setIsNewProductModalOpen(true)}
                          className="flex items-center gap-1 border-blue-300 hover:bg-blue-50"
                        >
                          <Package className="h-4 w-4 text-blue-600" /> New Product
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={addProductRow}
                          className="flex items-center gap-1 border-blue-300 hover:bg-blue-50 bg-transparent"
                        >
                          <Plus className="h-4 w-4 text-blue-600" /> Add Row
                        </Button>
                      </div>
                    </div>

                    <div className="flex-1 overflow-y-auto">
                      <div className="sticky top-0 z-10 grid grid-cols-12 gap-2 p-2 bg-blue-50 font-medium text-sm text-blue-800 border-b border-gray-200">
                        <div className="col-span-3">Product/Service</div>
                        <div className="col-span-2">Notes</div>
                        <div className="col-span-1 text-center">Quantity</div>
                        <div className="col-span-2 text-center">Price</div>
                        <div className="col-span-2 text-center">Cost</div>
                        <div className="col-span-1 text-center">Total</div>
                        <div className="col-span-1"></div>
                      </div>

                      {products.map((product, index) => (
                        <div
                          key={product.id}
                          className={`grid grid-cols-12 gap-2 p-2 border-b border-gray-200 ${
                            index % 2 === 0 ? "bg-white" : "bg-gray-50"
                          } hover:bg-blue-50 transition-colors`}
                        >
                          <div className="col-span-3">
                            {product.productId && product.productName ? (
                              <div className="flex items-center justify-between">
                                <div className="flex items-center gap-2 flex-1">
                                  {product.isService ? (
                                    <Wrench className="h-4 w-4 text-green-600 flex-shrink-0" />
                                  ) : (
                                    <Package className="h-4 w-4 text-blue-600 flex-shrink-0" />
                                  )}
                                  <span className="truncate flex-1 font-medium text-gray-900">
                                    {product.productName}
                                  </span>
                                </div>
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  className="h-8 w-8 p-0 text-gray-500 hover:text-blue-600"
                                  onClick={() => {
                                    updateProductRow(product.id, {
                                      productId: null,
                                      productName: "",
                                      price: 0,
                                      cost: 0,
                                      stock: 0,
                                      total: 0,
                                      notes: "",
                                      isService: false,
                                      serviceId: undefined,
                                    })
                                  }}
                                >
                                  <ChevronsUpDown className="h-4 w-4" />
                                </Button>
                              </div>
                            ) : (
                              <ProductSelectSimple
                                id={`product-select-${product.id}`}
                                value={product.productId}
                                onChange={(productId, productName, price, wholesalePrice, stock) =>
                                  handleProductSelect(product.id, productId, productName, price, wholesalePrice, stock)
                                }
                                onAddNew={() => setIsNewProductModalOpen(true)}
                                onAddNewService={() => setIsNewServiceModalOpen(true)}
                                userId={userId}
      />
                            )}
                          </div>
                          <div className="col-span-2">
                            <Input
                              type="text"
                              value={product.notes || ""}
                              onChange={(e) => {
                                updateProductRow(product.id, { notes: e.target.value })
                              }}
                              className="h-9"
                            />
                          </div>
                          <div className="col-span-1">
                            <Input
                              type="number"
                              min="1"
                              value={product.quantity}
                              onChange={(e) => {
                                const newQuantity = Number.parseInt(e.target.value) || 0
                                updateProductRow(product.id, { quantity: newQuantity })
                              }}
                              className="text-center h-9"
                            />
                          </div>
                          <div className="col-span-2">
                            <Input
                              type="number"
                              min="0"
                              step="0.01"
                              value={product.price}
                              onChange={(e) =>
                                updateProductRow(product.id, { price: Number.parseFloat(e.target.value) || 0 })
                              }
                              className="text-center h-9"
                            />
                          </div>
                          <div className="col-span-2">
                            <Input
                              type="number"
                              min="0"
                              step="0.01"
                              value={product.cost || 0}
                              onChange={(e) =>
                                updateProductRow(product.id, { cost: Number.parseFloat(e.target.value) || 0 })
                              }
                              className="text-center h-9"
                            />
                          </div>
                          <div className="col-span-1 flex items-center justify-center font-medium text-gray-900">
                            {currency} {product.total.toFixed(2)}
                          </div>
                          <div className="col-span-1 flex justify-center">
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              onClick={() => removeProductRow(product.id)}
                              disabled={products.length === 1}
                              className="h-8 w-8 p-0 text-gray-400 hover:text-red-500"
                            >
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Right side - Sale details */}
                <div className="md:w-1/3 flex flex-col h-full overflow-hidden bg-gray-50">
                  <div className="p-4 border-b border-gray-200">
                    <div className="space-y-4">
                      {/* Customer and Staff in single row */}
                      <div className="grid grid-cols-1 gap-3">
                        {/* Customer - full width */}
                        <div className="space-y-1">
                          <Label
                            htmlFor="customer"
                            className="text-sm font-medium text-gray-700 flex items-center"
                          >
                            <User className="h-3.5 w-3.5 mr-1 text-blue-600" />
                            Customer
                          </Label>
                          <CustomerSelectSimple
                            value={customerId}
                            initialCustomerName={customerName}
                            onChange={(value, name) => {
                              setCustomerId(value)
                              if (name) setCustomerName(name)
                              if (formAlert?.message.includes("customer")) {
                                setFormAlert(null)
                              }
                            }}
                            onAddNew={() => setIsNewCustomerModalOpen(true)}
                            userId={userId}
                            companyId={companyId}
                          />
                        </div>

                        {/* Staff, Status, Date in same row */}
                        <div className="grid grid-cols-3 gap-3">
                          <div className="space-y-1">
                            <Label
                              htmlFor="staff"
                              className="text-sm font-medium text-gray-700 flex items-center"
                            >
                              <User className="h-3.5 w-3.5 mr-1 text-green-600" />
                              Staff *
                            </Label>
                            <div className="h-9 rounded-md border border-gray-200 bg-white px-3 flex items-center text-sm text-gray-900">
                              {(activeStaff as any)?.name || "Authenticate staff from dashboard"}
                            </div>
                          </div>

                          <div className="space-y-1">
                            <Label className="text-sm font-medium text-gray-700 flex items-center">
                              Payment Status
                            </Label>
                            <Select
                              value={paymentStatus || "Pending"}
                              onValueChange={(val) => {
                                setPaymentStatus(val)
                                if (val === "Paid") {
                                  setReceivedAmount(totalAmount)
                                } else if (val === "Pending" || val === "Credit" || val === "COD") {
                                  setReceivedAmount(0)
                                } else if (val === "Partial") {
                                  if (receivedAmount >= totalAmount) {
                                    setReceivedAmount(0)
                                  }
                                }
                              }}
                            >
                              <SelectTrigger className="h-9 bg-white border-gray-300 text-gray-900 text-xs">
                                <SelectValue placeholder="Select payment status" />
                              </SelectTrigger>
                              <SelectContent className="bg-white border-gray-200">
                                <SelectItem value="Pending">Pending</SelectItem>
                                <SelectItem value="Credit">Credit</SelectItem>
                                <SelectItem value="Partial">Partial</SelectItem>
                                <SelectItem value="Paid">Paid</SelectItem>
                                {paymentStatus === "COD" && <SelectItem value="COD">COD</SelectItem>}
                              </SelectContent>
                            </Select>
                          </div>

                          <div className="space-y-1">
                            <Label htmlFor="date" className="text-sm font-medium text-gray-700">
                              Date
                            </Label>
                            <Popover>
                              <PopoverTrigger asChild>
                                <Button
                                  variant="outline"
                                  className={cn(
                                    "w-full h-9 justify-start text-left font-normal bg-white border-gray-300 text-gray-900 text-xs",
                                    !date && "text-muted-foreground",
                                  )}
                                >
                                  <CalendarIcon className="mr-1 h-3 w-3 flex-shrink-0" />
                                  <span className="truncate">{date ? format(date, "MMM dd, yyyy") : "Pick date"}</span>
                                </Button>
                              </PopoverTrigger>
                              <PopoverContent
                                className="w-auto p-0 bg-white border-gray-200"
                                align="start"
                              >
                                <Calendar
                                  mode="single"
                                  selected={date}
                                  onSelect={(newDate) => newDate && setDate(newDate)}
                                  className=""
                                />
                              </PopoverContent>
                            </Popover>
                          </div>
                        </div>

                        {/* Received Amount - always visible */}
                        <div className="space-y-1">
                          <Label
                            htmlFor="received_amount"
                            className="text-sm font-medium text-gray-700"
                          >
                            Received Amount
                          </Label>
                          <Input
                            id="received_amount"
                            type="number"
                            min="0"
                            max={totalAmount}
                            step="0.01"
                            value={receivedAmount}
                            disabled={paymentStatus !== "Partial"}
                            onChange={(e) => {
                              const val = Number.parseFloat(e.target.value) || 0
                              setReceivedAmount(val)
                              if (val >= totalAmount && totalAmount > 0) {
                                setPaymentStatus("Paid")
                              } else if (val > 0) {
                                setPaymentStatus("Partial")
                              } else {
                                if (paymentStatus !== "Credit" && paymentStatus !== "COD") {
                                  setPaymentStatus("Pending")
                                }
                              }
                            }}
                            className="h-9 bg-white border-gray-300 text-gray-900"
                            placeholder="0.00"
                          />
                          <p className="text-xs text-gray-500">
                            Remaining: {currency} {Math.max(0, totalAmount - receivedAmount).toFixed(2)}
                          </p>
                        </div>
                      </div>

                      {/* Payment Method - always visible */}
                      <div className="space-y-2">
                        <Label
                          htmlFor="payment-method"
                          className="text-sm font-medium text-gray-700 flex items-center"
                        >
                          <CreditCard className="h-3.5 w-3.5 mr-1 text-blue-600" />
                          Payment Method
                        </Label>
                        <RadioGroup
                          value={paymentMethod}
                          onValueChange={setPaymentMethod}
                          className="grid grid-cols-3 gap-2"
                          id="payment-method"
                        >
                          <div className="flex items-center space-x-2 bg-white p-2 rounded-md border border-gray-200">
                              <RadioGroupItem value="UPI" id="upi" />
                              <Label htmlFor="upi" className="cursor-pointer text-gray-700 text-sm">
                                UPI
                              </Label>
                            </div>
                            <div className="flex items-center space-x-2 bg-white p-2 rounded-md border border-gray-200">
                              <RadioGroupItem value="Cash" id="cash" />
                              <Label htmlFor="cash" className="cursor-pointer text-gray-700 text-sm">
                                Cash
                              </Label>
                            </div>
                            <div className="flex items-center space-x-2 bg-white p-2 rounded-md border border-gray-200">
                              <RadioGroupItem value="Card" id="card" />
                              <Label htmlFor="card" className="cursor-pointer text-gray-700 text-sm">
                                Card
                              </Label>
                            </div>
                            <div className="flex items-center space-x-2 bg-white p-2 rounded-md border border-gray-200">
                              <RadioGroupItem value="Bank Transfer" id="bank-transfer" />
                              <Label htmlFor="bank-transfer" className="cursor-pointer text-gray-700 text-sm">
                                Bank Transfer
                              </Label>
                            </div>
                            {paymentMethod === "COD" && (
                              <div className="flex items-center space-x-2 bg-white p-2 rounded-md border border-gray-200">
                                <RadioGroupItem value="COD" id="cod" />
                                <Label htmlFor="cod" className="cursor-pointer text-gray-700 text-sm">
                                  COD
                                </Label>
                              </div>
                            )}
                          </RadioGroup>
                          
                          {paymentMethod === "COD" && (
                            <div className="mt-3 pt-3 border-t border-gray-200">
                              <Label
                                htmlFor="advance_amount"
                                className="text-sm font-medium text-gray-700 block mb-1"
                              >
                                Advance Amount Collected
                              </Label>
                              <Input
                                id="advance_amount"
                                type="number"
                                min="0"
                                max={totalAmount}
                                step="0.01"
                                value={advanceAmount}
                                onChange={(e) => setAdvanceAmount(Number.parseFloat(e.target.value) || 0)}
                                className="h-9 bg-white border-gray-300 text-gray-900"
                                placeholder="0.00"
                              />
                            </div>
                          )}
                        </div>
                    </div>
                    
                    <SaleShippingSection
                      deviceId={saleDeviceId || deviceId}
                      value={shipping}
                      onChange={setShipping}
                      customerAddress={""}
                      currency={currency}
                      className="mt-2"
                      isJobCard={
                        saleType === "job_card" ||
                        String(shipping?.trackingId || "").startsWith("JC-") ||
                        String(shipping?.trackingId || "").startsWith("DOD")
                      }
                      customerName={customerName}
                      customerPhone={""}
                    />
                  </div>

                  {/* Sale summary */}
                  <div className="flex-1 p-4 flex flex-col overflow-y-auto">
                    <Card className="bg-white border-gray-200">
                      <CardHeader className="p-3 bg-blue-50 border-b border-gray-200">
                        <h3 className="font-medium text-blue-800">Sale Summary</h3>
                      </CardHeader>
                      <CardContent className="p-4 space-y-3">
                        <div className="flex justify-between items-center py-2 text-gray-700">
                          <span className="font-medium">Subtotal:</span>
                          <span className="text-lg">
                            {currency} {(typeof subtotal === "number" ? subtotal : 0).toFixed(2)}
                          </span>
                        </div>

                        <div className="flex justify-between items-center py-2 border-t border-gray-200">
                          <span className="font-medium text-gray-700">Discount:</span>
                          <div className="w-28">
                            <Input
                              type="number"
                              min="0"
                              step="0.01"
                              value={discountAmount}
                              onChange={(e) => setDiscountAmount(Number.parseFloat(e.target.value) || 0)}
                              className="text-right h-8"
                            />
                          </div>
                        </div>

                        {shipping?.fulfillmentType === "ship" && Number(shipping?.courierPaidExtra) > 0 && (
                          <div className="flex justify-between items-center py-2 border-t border-gray-200">
                            <span className="font-medium text-gray-700">Courier Charge:</span>
                            <span className="text-lg text-blue-700">+ {currency} {Number(shipping.courierPaidExtra).toFixed(2)}</span>
                          </div>
                        )}

                        <div className="flex justify-between items-center py-3 border-t border-gray-200 bg-blue-50 p-3 rounded-md">
                          <span className="font-bold text-blue-800 text-lg">Total Amount:</span>
                          <div className="font-bold text-blue-800 text-xl">
                            {currency} {(typeof totalAmount === "number" ? totalAmount : 0).toFixed(2)}
                          </div>
                        </div>
                      </CardContent>

                    </Card>

                    {/* Update Sale button */}
                    <div className="mt-4 mb-2">
                      <Button
                        onClick={handleSubmit}
                        disabled={isSubmitting}
                        className="w-full bg-green-600 hover:bg-green-700 text-white font-semibold h-auto py-3 shadow-md transition-all"
                      >
                        {isSubmitting ? (
                          <span className="flex items-center justify-center">
                            <Loader2 className="h-4 w-4 animate-spin mr-2" /> Updating...
                          </span>
                        ) : (
                          <span className="flex items-center justify-center">
                            <Receipt className="h-4 w-4 mr-2" /> Update Sale
                          </span>
                        )}
                      </Button>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>

      {/* New Customer Modal */}
      <NewCustomerModal
        isOpen={isNewCustomerModalOpen}
        onClose={() => setIsNewCustomerModalOpen(false)}
        onCustomerAdded={handleNewCustomer}
        userId={userId}
        companyId={companyId}
      />

      {/* New Product Modal */}
      <NewProductModal
        isOpen={isNewProductModalOpen}
        onClose={() => setIsNewProductModalOpen(false)}
        onSuccess={(product) =>
          handleNewProduct(product.id, product.name, product.price, product.wholesale_price, product.stock)
        }
        userId={userId}
        initialBarcode={newProductBarcode}
      />

      {/* New Service Modal */}
      <NewServiceModal
        isOpen={isNewServiceModalOpen}
        onClose={() => setIsNewServiceModalOpen(false)}
        onSuccess={handleNewService}
        userId={userId}
      />

      {/* Not Found Product Modal */}
      <Dialog open={isNotFoundModalOpen} onOpenChange={setIsNotFoundModalOpen}>
        <DialogContent className="max-w-md bg-white border-gray-200">
          <DialogHeader>
            <DialogTitle className="text-gray-900">Add New Product</DialogTitle>
          </DialogHeader>
          <div className="py-4">
            <FormAlert type="error" message="No product found with this barcode" className="mb-4" />
            <p className="text-sm text-gray-600 mb-4">
              Would you like to add a new product with this barcode?
            </p>
            <div className="flex justify-end gap-2 mt-4">
              <Button
                variant="outline"
                onClick={() => setIsNotFoundModalOpen(false)}
                className="border-gray-300 text-gray-700"
              >
                Cancel
              </Button>
              <Button
                onClick={() => {
                  setIsNotFoundModalOpen(false)
                  setIsNewProductModalOpen(true)
                }}
                className="bg-blue-600 hover:bg-blue-700 text-white"
              >
                Add New Product
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}
