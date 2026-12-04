import { useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'

import { getProducts } from '../services/products'
import { addToWishlist, getWishlist, removeFromWishlist } from '../services/wishlists'
import { toast } from '../components/ui/toaster'
import type { ProductFilters as FilterType } from '../components/ProductFilters'
import { defaultVariant, type Product } from '../types/product'

type ViewMode = 'grid' | 'list'

interface UseProductGridStateArgs {
  isAuthenticated: boolean
  addItem: (productId: string, quantity?: number, variantId?: string) => Promise<void>
}

export function useProductGridState({ isAuthenticated, addItem }: UseProductGridStateArgs) {
  const [products, setProducts] = useState<Product[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [filters, setFilters] = useState<FilterType>({})
  const [page, setPage] = useState(1)
  const [hasMore, setHasMore] = useState(false)
  const [isLoadingMore, setIsLoadingMore] = useState(false)
  const [viewMode, setViewMode] = useState<ViewMode>('grid')
  const [wishlistProductIds, setWishlistProductIds] = useState<Set<string>>(new Set())
  const [pendingCartProductIds, setPendingCartProductIds] = useState<Set<string>>(new Set())
  const [searchParams] = useSearchParams()
  const sentinelRef = useRef<HTMLDivElement>(null)
  const productGridRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const category = searchParams.get('category')
    if (category) {
      setFilters((prev) => ({ ...prev, category }))
      window.setTimeout(() => {
        productGridRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
      }, 100)
    }
  }, [searchParams])

  useEffect(() => {
    setPage(1)
    setLoading(true)
    setProducts([])
    setError(null)
  }, [filters])

  useEffect(() => {
    const fetchProducts = async () => {
      if (page === 1) setLoading(true)
      else setIsLoadingMore(true)
      setError(null)
      try {
        const response = await getProducts({ ...filters, page, limit: 20 })
        setProducts((prev) => (page === 1 ? response.products : [...prev, ...response.products]))
        setHasMore(response.hasMore)
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load products')
      } finally {
        setLoading(false)
        setIsLoadingMore(false)
      }
    }
    void fetchProducts()
  }, [filters, page])

  useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting && hasMore && !isLoadingMore && !loading) {
          setPage((prev) => prev + 1)
        }
      },
      { threshold: 0.1 },
    )
    const currentSentinel = sentinelRef.current
    if (currentSentinel) observer.observe(currentSentinel)
    return () => {
      if (currentSentinel) observer.unobserve(currentSentinel)
    }
  }, [hasMore, isLoadingMore, loading])

  useEffect(() => {
    if (!isAuthenticated) {
      setWishlistProductIds(new Set())
      return
    }
    getWishlist()
      .then((items) => setWishlistProductIds(new Set(items.map((item) => item.productId))))
      .catch(() => undefined)
  }, [isAuthenticated])

  useEffect(() => {
    const handleHashChange = () => {
      if (window.location.hash === '#collection') {
        window.setTimeout(() => {
          productGridRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
        }, 100)
      }
    }
    handleHashChange()
    window.addEventListener('hashchange', handleHashChange)
    return () => window.removeEventListener('hashchange', handleHashChange)
  }, [])

  const handleAddToCart = async (product: Product, quantity = 1) => {
    setPendingCartProductIds((prev) => new Set(prev).add(product.id))
    try {
      const variant = defaultVariant(product)
      await addItem(product.id, quantity, variant?.id)
      toast({
        title: 'Added to cart',
        description: `${product.name} has been added to your cart`,
        variant: 'success',
      })
    } catch (err) {
      toast({
        title: 'Error',
        description: err instanceof Error ? err.message : 'Failed to add to cart',
        variant: 'destructive',
      })
    } finally {
      setPendingCartProductIds((prev) => {
        const next = new Set(prev)
        next.delete(product.id)
        return next
      })
    }
  }

  const handleToggleWishlist = async (event: React.MouseEvent, productId: string) => {
    event.preventDefault()
    event.stopPropagation()
    if (!isAuthenticated) {
      toast({
        title: 'Sign in required',
        description: 'Please sign in to use your wishlist',
        variant: 'default',
      })
      return
    }

    try {
      if (wishlistProductIds.has(productId)) {
        await removeFromWishlist(productId)
        setWishlistProductIds((prev) => {
          const next = new Set(prev)
          next.delete(productId)
          return next
        })
        toast({ title: 'Removed from wishlist', variant: 'success' })
      } else {
        await addToWishlist(productId)
        setWishlistProductIds((prev) => new Set(prev).add(productId))
        toast({ title: 'Added to wishlist', variant: 'success' })
      }
    } catch (err) {
      toast({
        title: 'Error',
        description: err instanceof Error ? err.message : 'Failed to update wishlist',
        variant: 'destructive',
      })
    }
  }

  return {
    products,
    loading,
    error,
    filters,
    viewMode,
    wishlistProductIds,
    pendingCartProductIds,
    hasMore,
    isLoadingMore,
    sentinelRef,
    productGridRef,
    setFilters,
    setViewMode,
    handleAddToCart,
    handleToggleWishlist,
  }
}
