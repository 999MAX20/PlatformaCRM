ONE_C_EVENT_TYPES = {
    "sale": "sale_imported",
    "stock": "stock_imported",
    "product": "product_imported",
    "client": "client_imported",
    "counterparty": "counterparty_imported",
}

ONE_C_SUPPORTED_ENTITIES = ("clients", "sales", "products", "stock", "counterparties")


class OneCReadError(Exception):
    def __init__(self, code, *, status=None, retryable=False):
        super().__init__(code)
        self.code = code
        self.status = status
        self.retryable = retryable
